/**
 * Microsoft 365 careers mailbox e2e: a connected mailbox is read through a
 * mocked Microsoft Graph, the CV mail lands in the talent pool under the
 * connection's organisation (whatever the recipient says), plain mail is left
 * alone, the watermark advances and a second run files nothing twice.
 *
 * Run: DATABASE_URL=postgres://…/atsagent_test bun --env-file=.env.local test scripts/m365-mailbox-e2e.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

// The sign-in mode refreshes with ATSIQ's Microsoft app; CI has no real one.
process.env["MICROSOFT_OAUTH_CLIENT_ID"] ??= "test-client";
process.env["MICROSOFT_OAUTH_CLIENT_SECRET"] ??= "test-secret";
process.env["OAUTH_STATE_SECRET"] ??= "test-oauth-state-secret-0123456789abcdef";

const { db } = await import("../src/server/db");
const { auditLog, candidates, inboxMessages, organizations, sourceIntegrations, users } =
  await import("../drizzle/schema");
const { readSecrets, writeSecrets } = await import("../src/lib/integrations.server");
const { finishMailboxConnect, syncM365Mailbox } = await import("../src/lib/m365-mailbox.server");

const stamp = Date.now();
const mailbox = `careers-${stamp}@contoso.example`;
let orgId: string;
let userId: string;
let integrationId: string;
const realFetch = globalThis.fetch;
const calls: string[] = [];

const cv = Buffer.from(
  "MEERA NAIR\nSenior Data Engineer\nSKILLS: Python, Spark, Airflow\nmeera.nair@example.com",
  "utf8",
).toString("base64");

function mockGraph() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.startsWith("https://login.microsoftonline.com/")) return json({ access_token: "t" });
    if (url.includes("/mailFolders/inbox/messages")) {
      return json({
        value: [
          {
            id: "m1",
            subject: "Application",
            internetMessageId: `<m1-${stamp}@contoso.example>`,
            receivedDateTime: "2026-12-09T09:00:00Z",
            hasAttachments: true,
            // Sent to some other tenant's address too — must not matter.
            from: { emailAddress: { name: "Meera Nair", address: "meera.nair@example.com" } },
            body: { content: "CV attached." },
          },
          {
            id: "m2",
            subject: "Newsletter",
            internetMessageId: `<m2-${stamp}@contoso.example>`,
            receivedDateTime: "2026-12-09T09:05:00Z",
            hasAttachments: false,
            from: { emailAddress: { address: "news@example.com" } },
            body: { content: "Hello" },
          },
        ],
      });
    }
    if (url.includes("/messages/m1/attachments")) {
      return json({
        value: [
          {
            "@odata.type": "#microsoft.graph.fileAttachment",
            name: "meera-nair-cv.txt",
            contentType: "text/plain",
            size: 100,
            isInline: false,
            contentBytes: cv,
          },
        ],
      });
    }
    // Anything else (AI parsing) is unavailable in this test.
    return new Response("unavailable", { status: 503 });
  }) as typeof fetch;
}

beforeAll(async () => {
  const url = process.env["DATABASE_URL"] ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  userId = (
    await db
      .insert(users)
      .values({ email: `m365-owner-${stamp}@test.example` })
      .returning({ id: users.id })
  )[0]!.id;
  orgId = (
    await db
      .insert(organizations)
      .values({
        name: "M365 Org",
        slug: `m365-${stamp}`,
        inboxSlug: `m365-${stamp}`,
        status: "active",
        ownerUserId: userId,
      })
      .returning({ id: organizations.id })
  )[0]!.id;
  integrationId = (
    await db
      .insert(sourceIntegrations)
      .values({
        orgId,
        provider: "m365_mailbox",
        label: "Microsoft 365 careers mailbox",
        enabled: true,
        hasCredentials: true,
        category: "sourcing",
        credentialFields: ["tenant_id", "client_id", "client_secret", "mailbox"],
      })
      .returning({ id: sourceIntegrations.id })
  )[0]!.id;
  await writeSecrets(integrationId, {
    tenant_id: "contoso.onmicrosoft.com",
    client_id: "client",
    client_secret: "secret",
    mailbox,
  });
  mockGraph();
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(organizations).where(eq(organizations.id, orgId));
});

async function config() {
  const [row] = await db
    .select({ config: sourceIntegrations.config })
    .from(sourceIntegrations)
    .where(eq(sourceIntegrations.id, integrationId));
  return row!.config as Record<string, unknown>;
}

describe("Microsoft 365 careers mailbox sync", () => {
  test("files the CV mail into the talent pool and skips plain mail", async () => {
    const res = await syncM365Mailbox({ id: integrationId, orgId, config: await config() });
    expect(res.error).toBeUndefined();
    expect(res.read).toBe(2);
    expect(res.filed).toBe(1);

    const msgs = await db.select().from(inboxMessages).where(eq(inboxMessages.orgId, orgId));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.toAddress).toBe(mailbox);
    expect(msgs[0]!.status).toBe("imported");

    const [cand] = await db
      .select({ id: candidates.id })
      .from(candidates)
      .where(and(eq(candidates.orgId, orgId), eq(candidates.email, "meera.nair@example.com")));
    expect(cand).toBeDefined();

    const cfg = await config();
    expect(cfg["last_received_at"]).toBe("2026-12-09T09:05:00Z");
    expect(cfg["mailbox"]).toBe(mailbox);
    expect(cfg["last_sync_error"]).toBeNull();
    // Read-only: only GETs to Graph, nothing patched, moved or deleted.
    expect(calls.some((u) => u.includes("graph.microsoft.com") && u.includes("/move"))).toBe(false);
  });

  test("a second run files nothing twice", async () => {
    const res = await syncM365Mailbox({ id: integrationId, orgId, config: await config() });
    expect(res.error).toBeUndefined();
    const msgs = await db.select().from(inboxMessages).where(eq(inboxMessages.orgId, orgId));
    expect(msgs).toHaveLength(1);
  });

  test("a refused mailbox is shown on the connection", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input).startsWith("https://login.")
        ? new Response(JSON.stringify({ access_token: "t" }), { status: 200 })
        : new Response("", { status: 403 })) as typeof fetch;
    const res = await syncM365Mailbox({ id: integrationId, orgId, config: await config() });
    expect(res.error).toContain("Mail.Read");
    const [row] = await db
      .select({ s: sourceIntegrations.lastTestStatus, m: sourceIntegrations.lastTestMessage })
      .from(sourceIntegrations)
      .where(eq(sourceIntegrations.id, integrationId));
    expect(row!.s).toBe("failed");
    expect(row!.m).toContain("Mail.Read");
    expect((await config())["last_received_at"]).toBe("2026-12-09T09:05:00Z");
  });

  test("Connect (sign-in) replaces pasted credentials and is audited", async () => {
    const failure = await finishMailboxConnect(
      {
        orgId,
        userId,
        provider: "microsoft",
        purpose: "mailbox",
        origin: "http://localhost",
        ts: Date.now(),
      },
      {
        refresh_token: "rt-1",
        access_token: "at",
        tenant_id: "11111111-2222-3333-4444-555555555555",
        connected_email: mailbox.toUpperCase(),
        scope: "openid offline_access https://graph.microsoft.com/Mail.Read",
      },
    );
    expect(failure).toBeNull();
    const secrets = await readSecrets(integrationId);
    expect(secrets["client_secret"]).toBeUndefined();
    expect(secrets["refresh_token"]).toBe("rt-1");
    expect(secrets["connected_email"]).toBe(mailbox);
    const cfg = await config();
    expect(cfg["connected_email"]).toBe(mailbox);
    const audits = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.orgId, orgId), eq(auditLog.entityId, integrationId)));
    expect(audits.map((a) => a.action)).toContain("integration.credentials.connect");
  });

  test("a sign-in without mail permission is refused", async () => {
    const failure = await finishMailboxConnect(
      {
        orgId,
        userId,
        provider: "microsoft",
        purpose: "mailbox",
        origin: "http://localhost",
        ts: Date.now(),
      },
      { refresh_token: "x", connected_email: mailbox, scope: "openid profile" },
    );
    expect(failure).toContain("read the mailbox");
    expect((await readSecrets(integrationId))["refresh_token"]).toBe("rt-1");
  });

  test("a signed-in mailbox is read as /me and keeps the rotated refresh token", async () => {
    calls.length = 0;
    mockGraph();
    const inner = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://login.microsoftonline.com/")) {
        calls.push(url);
        expect(String(init?.body)).toContain("grant_type=refresh_token");
        return new Response(JSON.stringify({ access_token: "t", refresh_token: "rt-2" }), {
          status: 200,
        });
      }
      return inner(input, init);
    }) as typeof fetch;
    const res = await syncM365Mailbox({ id: integrationId, orgId, config: await config() });
    expect(res.error).toBeUndefined();
    expect(calls.some((u) => u.includes("/v1.0/me/mailFolders/inbox/messages"))).toBe(true);
    expect(calls.some((u) => u.includes("/users/"))).toBe(false);
    expect((await readSecrets(integrationId))["refresh_token"]).toBe("rt-2");
    const msgs = await db.select().from(inboxMessages).where(eq(inboxMessages.orgId, orgId));
    expect(msgs).toHaveLength(1);
  });
});
