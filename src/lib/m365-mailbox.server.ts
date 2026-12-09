/**
 * Microsoft 365 careers mailbox — read the organisation's own careers@ mailbox.
 *
 * For organisations that cannot forward their careers address to the ATSIQ
 * inbox. Two ways to connect:
 *  - Connect (normal): the HR head signs in as the careers mailbox with ATSIQ's
 *    own Microsoft app and grants delegated Mail.Read — it can read only the
 *    account that signed in. Refresh token stored encrypted; Microsoft rotates
 *    it and every run keeps the newest.
 *  - Advanced: the organisation registers its own Entra app with the
 *    application permission Mail.Read (admin consent), limited to the careers
 *    mailbox by an Exchange application access policy, and pastes the tenant
 *    ID, client ID, client secret and mailbox address. Used for shared
 *    mailboxes that cannot sign in. Pasted credentials win over a sign-in.
 * The scheduled
 * inbox sync then reads new mail from that mailbox's Inbox and files every
 * message with attachments through the same intake as forwarded mail — CVs
 * join the matching role or the talent pool, offer documents go to their offer.
 *
 * Read-only by design: nothing is marked read, moved or deleted. Progress is a
 * received-time watermark on the connection's config; provider message ids
 * make overlap and re-delivery harmless (inbox_messages unique key).
 *
 * Hosts are fixed Microsoft endpoints; the tenant and mailbox are validated and
 * URL-encoded before they become path segments.
 */
import { and, eq } from "drizzle-orm";

import { organizations, sourceIntegrations, users } from "@db/schema";
import { db } from "../server/db";
import { env } from "../server/env";
import type { OAuthState } from "./oauth-state";
import type { InboundAttachment, InboundMail } from "./local-inbox.server";

export const M365_PROVIDER = "m365_mailbox";
export const M365_FIELDS = ["tenant_id", "client_id", "client_secret", "mailbox"] as const;

const GRAPH = "https://graph.microsoft.com/v1.0";
/** Same caps as the inbound webhook (src/routes/api/public/inbound-email.ts). */
const MAX_ATTACHMENT_BYTES = 10_000_000;
const MAX_ATTACHMENTS = 10;
/** Messages read per organisation per sync run. */
const PAGE = 25;
/** A first sync reaches this far back. */
const FIRST_SYNC_DAYS = 7;
/** Per Microsoft call, so a hung request cannot stall the cron run. */
const MS_TIMEOUT = 30_000;

const TENANT_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{1,99}$/;
const MAILBOX_RE = /^[^\s@/\\?#]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/** What the one-click connect asks Microsoft for: read mail, stay signed in. */
export const M365_DELEGATED_SCOPE =
  "offline_access openid profile email https://graph.microsoft.com/Mail.Read";

export const M365_SIGNIN_HELP =
  "Microsoft refused access to the careers mailbox. Connect it again; if Microsoft asks for approval, your Microsoft 365 admin approves ATSIQ once.";

export const M365_PERMISSION_HELP =
  "Microsoft refused access to the mailbox (403). Ask your Microsoft 365 admin to give the app registration the " +
  "Microsoft Graph application permission Mail.Read with admin consent, and to allow it the careers mailbox in " +
  "the Exchange application access policy.";

type Secrets = Record<string, string>;

export function m365Missing(s: Secrets): string[] {
  return M365_FIELDS.filter((k) => !s[k]?.trim());
}

/** Validated, trimmed connection settings, or an error message for the person. */
export function m365Settings(
  s: Secrets,
):
  | { ok: true; tenant: string; clientId: string; secret: string; mailbox: string }
  | { ok: false; error: string } {
  const missing = m365Missing(s);
  if (missing.length) return { ok: false, error: `Missing: ${missing.join(", ")}.` };
  const tenant = s["tenant_id"]!.trim();
  const mailbox = s["mailbox"]!.trim().toLowerCase();
  if (!TENANT_RE.test(tenant)) return { ok: false, error: "The tenant ID is not valid." };
  if (!MAILBOX_RE.test(mailbox))
    return { ok: false, error: "The mailbox is not a valid e-mail address." };
  return {
    ok: true,
    tenant,
    clientId: s["client_id"]!.trim(),
    secret: s["client_secret"]!.trim(),
    mailbox,
  };
}

async function appToken(tenant: string, clientId: string, secret: string): Promise<string> {
  const res = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    {
      method: "POST",
      signal: AbortSignal.timeout(MS_TIMEOUT),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: clientId,
        client_secret: secret,
        scope: "https://graph.microsoft.com/.default",
      }),
    },
  );
  if (!res.ok) {
    // Reflect the status only — Microsoft's body can echo tenant details.
    throw new Error(
      res.status === 400 || res.status === 401
        ? "Microsoft did not accept the tenant ID, client ID or client secret (it may have expired)."
        : `Microsoft sign-in returned ${res.status}.`,
    );
  }
  const body = (await res.json()) as { access_token?: string };
  if (!body.access_token) throw new Error("Microsoft sign-in returned no token.");
  return body.access_token;
}

/** An open careers mailbox: a Graph token, the path to it, its address. */
export type MailboxAccess = { token: string; base: string; mailbox: string; refused: string };

/** Refresh a signed-in connection's token; keep the rotated refresh token. */
async function delegatedToken(integrationId: string, s: Secrets): Promise<string> {
  const clientId = env.MICROSOFT_OAUTH_CLIENT_ID ?? "";
  const clientSecret = env.MICROSOFT_OAUTH_CLIENT_SECRET ?? "";
  if (!clientId || !clientSecret)
    throw new Error(
      "Microsoft sign-in is not set up on this platform — ask your ATSIQ administrator.",
    );
  const tenant = TENANT_RE.test(s["tenant_id"] ?? "") ? s["tenant_id"]! : "organizations";
  const res = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    {
      method: "POST",
      signal: AbortSignal.timeout(MS_TIMEOUT),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: s["refresh_token"] ?? "",
        scope: M365_DELEGATED_SCOPE,
      }),
    },
  );
  if (!res.ok)
    throw new Error(
      res.status === 400 || res.status === 401
        ? "The careers mailbox sign-in has expired or was revoked. Connect it again."
        : `Microsoft sign-in returned ${res.status}.`,
    );
  const body = (await res.json()) as { access_token?: string; refresh_token?: string };
  if (!body.access_token) throw new Error("Microsoft sign-in returned no token.");
  if (body.refresh_token && body.refresh_token !== s["refresh_token"]) {
    const { writeSecrets } = await import("./integrations.server");
    await writeSecrets(integrationId, { refresh_token: body.refresh_token });
  }
  return body.access_token;
}

/**
 * Open the connection's mailbox. Pasted app credentials (Advanced) win;
 * otherwise the signed-in account. Throws a message meant for the person.
 */
export async function openMailbox(integrationId: string, s: Secrets): Promise<MailboxAccess> {
  if (s["client_secret"]?.trim()) {
    const set = m365Settings(s);
    if (!set.ok) throw new Error(set.error);
    return {
      token: await appToken(set.tenant, set.clientId, set.secret),
      base: userPath(set.mailbox),
      mailbox: set.mailbox,
      refused: M365_PERMISSION_HELP,
    };
  }
  if (s["refresh_token"]?.trim()) {
    const mailbox = (s["connected_email"] ?? "").trim().toLowerCase();
    return {
      token: await delegatedToken(integrationId, s),
      base: "/me",
      mailbox,
      refused: M365_SIGNIN_HELP,
    };
  }
  throw new Error("Not connected — press Connect careers mailbox.");
}

async function graphGet<T>(
  access: Pick<MailboxAccess, "token" | "refused">,
  path: string,
  textBody = false,
): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${access.token}` };
  if (textBody) headers["Prefer"] = 'outlook.body-content-type="text"';
  const res = await fetch(`${GRAPH}${path}`, { headers, signal: AbortSignal.timeout(MS_TIMEOUT) });
  if (res.status === 403 || res.status === 401) throw new Error(access.refused);
  if (res.status === 404) throw new Error("Microsoft 365 has no mailbox at that address.");
  if (!res.ok) throw new Error(`Microsoft Graph returned ${res.status}.`);
  return (await res.json()) as T;
}

const userPath = (mailbox: string) => `/users/${encodeURIComponent(mailbox)}`;

/** Test button: open the mailbox and read its Inbox folder. */
export async function testM365Mailbox(
  integrationId: string,
  s: Secrets,
): Promise<{ status: "ok" | "pending" | "failed"; message: string }> {
  if (!s["client_secret"]?.trim() && !s["refresh_token"]?.trim()) {
    const set = m365Settings(s);
    return { status: "pending", message: set.ok ? "Not connected." : set.error };
  }
  try {
    const access = await openMailbox(integrationId, s);
    const folder = await graphGet<{ totalItemCount?: number }>(
      access,
      `${access.base}/mailFolders/inbox?$select=totalItemCount`,
    );
    return {
      status: "ok",
      message: `Reading ${access.mailbox} — ${folder.totalItemCount ?? 0} messages in the Inbox.`,
    };
  } catch (e) {
    return { status: "failed", message: (e as Error).message };
  }
}

/* ------------------------------------------------------------------ sync */

export type GraphMessage = {
  id: string;
  subject?: string | null;
  internetMessageId?: string | null;
  receivedDateTime: string;
  hasAttachments?: boolean;
  from?: { emailAddress?: { name?: string | null; address?: string | null } } | null;
  body?: { content?: string | null } | null;
};

export type GraphAttachment = {
  "@odata.type"?: string;
  name?: string | null;
  contentType?: string | null;
  size?: number;
  isInline?: boolean;
  contentBytes?: string | null;
};

/** One Graph message + its attachments → the intake's mail shape. */
export function toInboundMail(
  mailbox: string,
  msg: GraphMessage,
  attachments: GraphAttachment[],
): InboundMail {
  const addr = msg.from?.emailAddress?.address?.trim() ?? "";
  const name = msg.from?.emailAddress?.name?.trim() ?? "";
  const files: InboundAttachment[] = attachments
    .filter(
      (a) =>
        a["@odata.type"] === "#microsoft.graph.fileAttachment" &&
        !a.isInline &&
        a.name &&
        a.contentBytes &&
        (a.size ?? a.contentBytes.length * 0.75) <= MAX_ATTACHMENT_BYTES,
    )
    .slice(0, MAX_ATTACHMENTS)
    .map((a) => ({
      filename: a.name!.slice(0, 300),
      content: a.contentBytes!,
      contentType: a.contentType ?? undefined,
    }));
  return {
    to: mailbox,
    from: name && addr ? `${name.replace(/[<>"]/g, "")} <${addr}>` : addr,
    subject: msg.subject?.slice(0, 500) ?? null,
    text: (msg.body?.content ?? "").slice(0, 500_000) || null,
    // Same id a forwarded copy carries, so forwarding + polling never double-file.
    messageId: (msg.internetMessageId || `m365:${msg.id}`).slice(0, 300),
    attachments: files,
  };
}

export type M365SyncResult = {
  orgId: string;
  read: number;
  filed: number;
  error?: string;
};

/**
 * Read new mail for one organisation's connection and file it. Never throws:
 * a failure is stamped on the connection so the Integrations card shows it.
 */
export async function syncM365Mailbox(row: {
  id: string;
  orgId: string;
  config: Record<string, unknown>;
}): Promise<M365SyncResult> {
  const out: M365SyncResult = { orgId: row.orgId, read: 0, filed: 0 };
  const stamp = async (config: Record<string, unknown>, failure?: string) => {
    await db
      .update(sourceIntegrations)
      .set({
        config: config as Record<string, string>,
        ...(failure
          ? { lastTestStatus: "failed", lastTestMessage: failure, lastTestedAt: new Date() }
          : {}),
      })
      .where(and(eq(sourceIntegrations.id, row.id), eq(sourceIntegrations.orgId, row.orgId)));
  };

  try {
    const { readSecrets } = await import("./integrations.server");
    const access = await openMailbox(row.id, await readSecrets(row.id));
    const set = { mailbox: access.mailbox };

    const since =
      typeof row.config["last_received_at"] === "string" && row.config["mailbox"] === set.mailbox
        ? (row.config["last_received_at"] as string)
        : new Date(Date.now() - FIRST_SYNC_DAYS * 86_400_000).toISOString();

    const query = new URLSearchParams({
      $filter: `receivedDateTime ge ${since}`,
      $orderby: "receivedDateTime asc",
      $top: String(PAGE),
      $select: "id,subject,internetMessageId,receivedDateTime,hasAttachments,from,body",
    });
    const page = await graphGet<{ value?: GraphMessage[] }>(
      access,
      `${access.base}/mailFolders/inbox/messages?${query.toString()}`,
      true,
    );

    const { fileMailForOrg } = await import("./local-inbox.server");
    let watermark = since;
    for (const msg of page.value ?? []) {
      out.read++;
      // Applications and offer documents always carry a file; plain mail stays in Outlook.
      if (msg.hasAttachments) {
        const att = await graphGet<{ value?: GraphAttachment[] }>(
          access,
          `${access.base}/messages/${encodeURIComponent(msg.id)}/attachments`,
        );
        const result = await fileMailForOrg(
          row.orgId,
          toInboundMail(set.mailbox, msg, att.value ?? []),
        );
        if (
          result.status === "imported" ||
          result.status === "updated" ||
          result.status === "stored"
        )
          out.filed++;
      }
      watermark = msg.receivedDateTime;
    }

    await stamp({
      ...row.config,
      mailbox: set.mailbox,
      last_received_at: watermark,
      last_sync_at: new Date().toISOString(),
      last_sync_error: null,
    });
  } catch (e) {
    out.error = e instanceof Error ? e.message : "Mailbox sync failed.";
    await stamp(
      { ...row.config, last_sync_at: new Date().toISOString(), last_sync_error: out.error },
      out.error,
    ).catch(() => undefined);
  }
  return out;
}

/** Every enabled Microsoft 365 mailbox connection with credentials, one org at a time. */
export async function syncAllM365Mailboxes(): Promise<M365SyncResult[]> {
  const rows = await db
    .select({
      id: sourceIntegrations.id,
      orgId: sourceIntegrations.orgId,
      config: sourceIntegrations.config,
    })
    .from(sourceIntegrations)
    .innerJoin(organizations, eq(organizations.id, sourceIntegrations.orgId))
    .where(
      and(
        eq(organizations.status, "active"),
        eq(sourceIntegrations.provider, M365_PROVIDER),
        eq(sourceIntegrations.enabled, true),
        eq(sourceIntegrations.hasCredentials, true),
      ),
    );
  const results: M365SyncResult[] = [];
  for (const r of rows) {
    if (!r.orgId) continue;
    results.push(
      await syncM365Mailbox({
        id: r.id,
        orgId: r.orgId,
        config: (r.config as Record<string, unknown>) ?? {},
      }),
    );
  }
  return results;
}

/* --------------------------------------------------------------- connect */

/**
 * Store a careers-mailbox sign-in (called from the shared Microsoft callback
 * after the signed state and the account's domain were checked). Replaces any
 * pasted credentials, switches the connection on and audits the change.
 * Returns a message for the person on failure.
 */
export async function finishMailboxConnect(
  state: OAuthState,
  tokens: Record<string, string>,
): Promise<string | null> {
  if (!tokens["refresh_token"])
    return "Microsoft did not allow ATSIQ to stay signed in. Connect again and accept every permission.";
  const scope = (tokens["scope"] ?? "").toLowerCase();
  if (scope && !scope.includes("mail.read"))
    return "Microsoft did not grant permission to read the mailbox. Your Microsoft 365 admin may need to approve ATSIQ once.";

  const [row] = await db
    .select({ id: sourceIntegrations.id, config: sourceIntegrations.config })
    .from(sourceIntegrations)
    .where(
      and(
        eq(sourceIntegrations.orgId, state.orgId),
        eq(sourceIntegrations.provider, M365_PROVIDER),
      ),
    )
    .limit(1);
  if (!row) return "The careers mailbox connection is missing for this organisation.";

  const { clearSecrets, writeSecrets } = await import("./integrations.server");
  const mailbox = (tokens["connected_email"] ?? "").trim().toLowerCase();
  await clearSecrets(row.id);
  await writeSecrets(row.id, {
    refresh_token: tokens["refresh_token"],
    tenant_id: tokens["tenant_id"] ?? "",
    connected_email: mailbox,
  });
  const config = { ...((row.config ?? {}) as Record<string, unknown>) };
  await db
    .update(sourceIntegrations)
    .set({
      enabled: true,
      hasCredentials: true,
      config: {
        ...config,
        connected_email: mailbox,
        connected_at: new Date().toISOString(),
        last_sync_error: null,
      },
      lastTestStatus: "ok",
      lastTestMessage: `Connected as ${mailbox}.`,
      lastTestedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(sourceIntegrations.id, row.id), eq(sourceIntegrations.orgId, state.orgId)));

  const [who] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, state.userId))
    .limit(1);
  const { writeAudit } = await import("../server/audit");
  await writeAudit({
    actor: who?.email ?? state.userId,
    orgId: state.orgId,
    actorUserId: state.userId,
    action: "integration.credentials.connect",
    entityType: "integration",
    entityId: row.id,
    detail: { provider: M365_PROVIDER, mailbox },
  });
  return null;
}
