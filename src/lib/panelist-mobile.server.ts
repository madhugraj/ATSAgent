/**
 * Panel members add their own mobile (migration 0093) so the AI assistant can
 * phone them when they have not answered an interview time (the panel time
 * check, 0092). Each panellist has one private link, /panel-mobile/<token>:
 * the token is derived (HMAC of the server secret and the panellist), only its
 * SHA-256 is stored, and it opens that one form — their name, the
 * organisation, the last four digits on file. Saving is audited as the
 * panellist; they may also say "no AI calls".
 *
 * Every panellist must add one: an active panellist with no mobile is e-mailed
 * the link every 2 days until they do (the agent tick, in every organisation —
 * a silent panellist can then be phoned), the HR heads (else the owners) are
 * told after two unanswered asks, and every interviewer brief carries the link
 * until a number is saved. "No AI calls" on the same page stops the asks.
 */
import { createHash, createHmac } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";

import { organizations, panelists } from "@db/schema";
import { db } from "../server/db";

export const MOBILE_ASK = { everyDays: 2, hrAfterAsks: 2 } as const;

const hash = (t: string) => createHash("sha256").update(t).digest("hex");

/** The panellist's private link token (stable; stored as a hash). */
export async function mobileToken(orgId: string, panelistId: string): Promise<string> {
  const { env } = await import("../server/env");
  const token = createHmac("sha256", `panel-mobile:${env.SESSION_SECRET}`)
    .update(`${orgId}:${panelistId}`)
    .digest("hex");
  await db
    .update(panelists)
    .set({ mobileTokenHash: hash(token) })
    .where(and(eq(panelists.id, panelistId), eq(panelists.orgId, orgId)));
  return token;
}

export async function mobileUrl(orgId: string, panelistId: string): Promise<string> {
  const { env } = await import("../server/env");
  return `${env.PUBLIC_SITE_URL.replace(/\/$/, "")}/panel-mobile/${await mobileToken(orgId, panelistId)}`;
}

async function byToken(token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const [r] = await db
    .select({ p: panelists, orgName: organizations.name })
    .from(panelists)
    .innerJoin(organizations, eq(organizations.id, panelists.orgId))
    .where(and(eq(panelists.mobileTokenHash, hash(token)), eq(panelists.active, true)))
    .limit(1);
  return r ?? null;
}

export type PublicMobileAsk = {
  firstName: string;
  orgName: string;
  phoneLast4: string | null;
  aiCalls: boolean;
};

export async function publicMobileAsk(token: string): Promise<PublicMobileAsk | null> {
  const r = await byToken(token);
  if (!r) return null;
  return {
    firstName: r.p.fullName.trim().split(/\s+/)[0] ?? r.p.fullName,
    orgName: r.orgName,
    phoneLast4: r.p.phone ? r.p.phone.replace(/\D/g, "").slice(-4) || null : null,
    aiCalls: !r.p.aiCallOptOutAt,
  };
}

/** The panellist saves their mobile (or says no AI calls). Audited as them. */
export async function saveMobileByLink(
  token: string,
  input: { phone: string | null; aiCalls: boolean },
): Promise<{ ok: true; phoneLast4: string | null } | { ok: false; error: string }> {
  const r = await byToken(token);
  if (!r) return { ok: false, error: "This link is not valid." };
  const { dialNumber } = await import("../server/voice/phone");
  const clean = input.phone?.trim() || null;
  const n = clean ? dialNumber(clean) : null;
  if (clean && !n)
    return { ok: false, error: "Enter an Indian mobile number (10 digits, optionally +91)." };
  const now = new Date();
  await db
    .update(panelists)
    .set({
      phone: clean,
      aiCallOptOutAt: input.aiCalls ? null : (r.p.aiCallOptOutAt ?? now),
      updatedAt: now,
    })
    .where(and(eq(panelists.id, r.p.id), eq(panelists.orgId, r.p.orgId)));
  const { writeAudit } = await import("../server/audit");
  await writeAudit({
    actor: `panelist:${r.p.email}`,
    orgId: r.p.orgId,
    action: "panelist.phone_set",
    entityType: "panelist",
    entityId: r.p.id,
    detail: { last4: n?.last4 ?? null, removed: !n, self: true, aiCalls: input.aiCalls },
  });
  return { ok: true, phoneLast4: n?.last4 ?? null };
}

/** Whether an ask is due (pure): no number yet, not opted out, spaced out. */
export function askDue(
  p: {
    phone: string | null;
    aiCallOptOutAt: Date | null;
    phoneAskCount: number;
    phoneAskedAt: Date | null;
  },
  now: number,
): boolean {
  if (p.phone || p.aiCallOptOutAt) return false;
  return !p.phoneAskedAt || now - p.phoneAskedAt.getTime() >= MOBILE_ASK.everyDays * 864e5;
}

/** E-mail one panellist their link (counts as an ask). */
export async function askForMobile(
  orgId: string,
  panelistId: string,
  now = Date.now(),
): Promise<boolean> {
  const [p] = await db
    .select({ p: panelists, orgName: organizations.name })
    .from(panelists)
    .innerJoin(organizations, eq(organizations.id, panelists.orgId))
    .where(
      and(eq(panelists.id, panelistId), eq(panelists.orgId, orgId), eq(panelists.active, true)),
    )
    .limit(1);
  if (!p || !askDue(p.p, now)) return false;
  const [claimed] = await db
    .update(panelists)
    .set({ phoneAskedAt: new Date(now), phoneAskCount: sql`${panelists.phoneAskCount} + 1` })
    .where(and(eq(panelists.id, panelistId), eq(panelists.phoneAskCount, p.p.phoneAskCount)))
    .returning({ n: panelists.phoneAskCount });
  if (!claimed) return false;
  const { enqueueEmail } = await import("./email-outbox.server");
  await enqueueEmail({
    orgId,
    kind: "panel_mobile_ask",
    templateName: "panel_mobile_ask",
    toEmail: p.p.email,
    idempotencyKey: `panel-mobile-ask:${panelistId}:${claimed.n}`,
    templateData: {
      firstName: p.p.fullName.trim().split(/\s+/)[0] ?? p.p.fullName,
      orgName: p.orgName,
      actionUrl: await mobileUrl(orgId, panelistId),
      again: claimed.n > 1 ? "yes" : undefined,
    },
  });
  // Two asks unanswered: HR hears, once, so a person follows it up.
  if (claimed.n === MOBILE_ASK.hrAfterAsks + 1) {
    const heads = (await db.execute(sql`
      select distinct u.email from user_roles ur join users u on u.id = ur.user_id
       where ur.org_id = ${orgId} and ur.role = 'hr_head'
      union
      select distinct m.email from org_members m
       where m.org_id = ${orgId} and m.is_owner and m.email is not null
         and not exists (select 1 from user_roles x where x.org_id = ${orgId} and x.role = 'hr_head')
    `)) as unknown as { email: string }[];
    const { env } = await import("../server/env");
    for (const { email } of heads)
      await enqueueEmail({
        orgId,
        kind: "member_reminder",
        templateName: "member_reminder",
        toEmail: email,
        idempotencyKey: `panel-mobile-missing:${panelistId}:${email}`,
        templateData: {
          heading: `${p.p.fullName} has not added their mobile`,
          message: `${p.p.fullName} (${p.p.email}) is on interview panels and has been asked ${MOBILE_ASK.hrAfterAsks} times to add a mobile number, without an answer. Without it the assistant cannot phone them when they have not confirmed an interview time. Please follow up, or add it in the panel directory.`,
          actionUrl: `${env.PUBLIC_SITE_URL.replace(/\/$/, "")}/organization`,
        },
      });
  }
  return true;
}

/**
 * Run by the agent tick, in every organisation: ask every active panellist
 * with no mobile, every 2 days, until they add one (or say no AI calls).
 */
export async function sweepMobileAsks(orgId?: string, now = Date.now()): Promise<number> {
  const rows = await db
    .select({ id: panelists.id, orgId: panelists.orgId })
    .from(panelists)
    .where(
      and(
        orgId ? eq(panelists.orgId, orgId) : sql`true`,
        eq(panelists.active, true),
        sql`${panelists.phone} is null`,
        sql`${panelists.aiCallOptOutAt} is null`,
        sql`(${panelists.phoneAskedAt} is null or ${panelists.phoneAskedAt} <= ${new Date(now - MOBILE_ASK.everyDays * 864e5).toISOString()}::timestamptz)`,
      ),
    )
    .limit(100);
  let asked = 0;
  for (const r of rows) if (await askForMobile(r.orgId, r.id, now).catch(() => false)) asked++;
  return asked;
}
