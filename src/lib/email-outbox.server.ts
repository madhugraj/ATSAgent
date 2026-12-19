/**
 * Durable email outbox for candidate communications.
 *
 * Trigger points enqueue rows here (cheap insert, idempotency-key deduped) and
 * /api/public/process-email-outbox drains them through sendTemplateEmail with
 * retries + backoff. Per-org toggles live in email_settings (defaults = all on).
 * Server-only.
 */
import { withOrg } from "../server/org-scope";
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";

import { db } from "../server/db";
import {
  emailOutbox,
  emailSettings,
  organizations,
  type EmailOutboxAttachment,
  type EmailOutboxKind,
  type EmailOutboxStatus,
} from "@db/schema";
import { sendTemplateEmail } from "./email-templates/send-email";
import { isPlaceholderEmail } from "./candidates/identity-normalise";
import { DEFAULT_EMAIL_SETTINGS, type EmailSettingsEffective } from "./email-settings.shared";

const MAX_ATTEMPTS = 5;
const ACK_HOURLY_CAP = 50;
const CLAIM_LEASE_MINUTES = 5;

/**
 * Guardrail on automated mail to one candidate, counted across every kind:
 * at most this many in 24 hours and in 7 days. Anything over is stored as
 * `suppressed` (never sent) and the hiring desk is told. Application
 * acknowledgements and released offers (a person's release) are exempt.
 */
export const CANDIDATE_DAILY_CAP = 3;
export const CANDIDATE_WEEKLY_CAP = 6;
/**
 * Never capped: they confirm what the candidate did or must know (an
 * acknowledgement, a released offer, the invite for a booked round). They
 * still count towards the cap, so the chasers after them are held back.
 */
const CAP_EXEMPT: ReadonlySet<EmailOutboxKind> = new Set([
  "ack",
  "offer_released",
  "interview_invite",
]);
/** Mail to the candidate (staff mail has no per-kind toggle). */
export function isCandidateMail(kind: EmailOutboxKind): boolean {
  return KIND_TOGGLE[kind] !== null;
}
/** Kinds where a newer email replaces one still waiting to go. */
const REPLACES_QUEUED: ReadonlySet<EmailOutboxKind> = new Set(["stage_update"]);

/** Why this email would break the cap, or null when it may go. */
export function capReason(sentLastDay: number, sentLastWeek: number): string | null {
  if (sentLastDay >= CANDIDATE_DAILY_CAP)
    return `cap: ${sentLastDay} emails to this candidate in the last 24 hours (limit ${CANDIDATE_DAILY_CAP})`;
  if (sentLastWeek >= CANDIDATE_WEEKLY_CAP)
    return `cap: ${sentLastWeek} emails to this candidate in the last 7 days (limit ${CANDIDATE_WEEKLY_CAP})`;
  return null;
}

async function candidateMailCounts(
  orgId: string,
  to: string,
): Promise<{ day: number; week: number }> {
  const candidateKinds = (Object.keys(KIND_TOGGLE) as EmailOutboxKind[]).filter(
    (k) => isCandidateMail(k) && k !== "ack",
  );
  const [row] = await db
    .select({
      day: sql<number>`count(*) filter (where ${emailOutbox.createdAt} > now() - interval '1 day')::int`,
      week: sql<number>`count(*)::int`,
    })
    .from(emailOutbox)
    .where(
      and(
        eq(emailOutbox.orgId, orgId),
        eq(emailOutbox.toEmail, to),
        inArray(emailOutbox.kind, candidateKinds),
        inArray(emailOutbox.status, ["queued", "sent"]),
        gte(emailOutbox.createdAt, new Date(Date.now() - 7 * 864e5)),
      ),
    );
  return { day: row?.day ?? 0, week: row?.week ?? 0 };
}

/** Tell the role's hiring desk that an email was held back (best effort). */
async function noteCapped(
  orgId: string,
  applicationId: string | null | undefined,
  kind: EmailOutboxKind,
  reason: string,
): Promise<void> {
  if (!applicationId) return;
  try {
    const { applications, candidates } = await import("@db/schema");
    const [app] = await db
      .select({ req: applications.requisitionId, name: candidates.fullName })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .where(and(eq(applications.orgId, orgId), eq(applications.id, applicationId)))
      .limit(1);
    if (!app?.req) return;
    const { conversationForRequisition, postMessage } = await import("../server/desk/desk.server");
    const conv = await conversationForRequisition(orgId, app.req);
    if (!conv) return;
    const what = kind.replace(/_/g, " ");
    const why = reason.startsWith("budget: ")
      ? reason.slice(8)
      : `they have reached the limit of ${reason.includes("24 hours") ? `${CANDIDATE_DAILY_CAP} a day` : `${CANDIDATE_WEEKLY_CAP} a week`}`;
    await postMessage(conv, {
      role: "desk",
      applicationId,
      body: `Blocked a ${what} email to ${app.name ?? "the candidate"}: ${why}. Contact them directly if it cannot wait.`,
    });
  } catch {
    // The cap holds whether or not the desk could be told.
  }
}

/** Per-kind org toggle; null = governed only by the master switch (internal mail). */
const KIND_TOGGLE: Record<
  EmailOutboxKind,
  "ackEnabled" | "stageEnabled" | "interviewEnabled" | "offerEnabled" | null
> = {
  ack: "ackEnabled",
  stage_update: "stageEnabled",
  interview_invite: "interviewEnabled",
  offer_released: "offerEnabled",
  assessment_invite: "stageEnabled",
  member_reminder: null,
  document_request: "offerEnabled",
  role_invite: "stageEnabled",
  pool_match_intro: "stageEnabled",
  // Internal mail to a member: governed by the master switch only.
  interviewer_brief: null,
  interview_slots: "interviewEnabled",
  compensation_form: "stageEnabled",
  offer_negotiation: "offerEnabled",
  screening_call_booked: "stageEnabled",
  // The silent panel agent's summary to the panel: internal mail to members.
  panel_summary: null,
  // Asking a panelist whether offered times work: internal mail to members.
  panel_time_check: null,
  // Reminding a panelist to answer an interview time: internal mail.
  panel_reminder: null,
  // Asking a panel member for their mobile (AI time-check calls): internal mail.
  panel_mobile_ask: null,
  // Pre-interview reminders: the candidate (interview toggle) and the panel (internal).
  interview_reminder: "interviewEnabled",
  interviewer_reminder: null,
};

export async function getOrgEmailSettings(orgId: string): Promise<EmailSettingsEffective> {
  const [row] = await db
    .select()
    .from(emailSettings)
    .where(eq(emailSettings.orgId, orgId))
    .limit(1);
  if (!row) return DEFAULT_EMAIL_SETTINGS;
  return {
    enabled: row.enabled,
    ackEnabled: row.ackEnabled,
    stageEnabled: row.stageEnabled,
    interviewEnabled: row.interviewEnabled,
    offerEnabled: row.offerEnabled,
    replyTo: row.replyTo,
    timezone: row.timezone,
  };
}

/** Formats a date for email copy in the org's timezone; falls back to UTC on a bad tz. */
export function formatInOrgTZ(date: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: timezone,
      timeZoneName: "short",
    }).format(date);
  } catch {
    return `${date.toUTCString()} (UTC)`;
  }
}

/**
 * Where a candidate's reply should go: the reply-to set in Candidate emails,
 * else the organisation's careers e-mail, else its own careers inbox address
 * — which files CVs and pre-onboarding documents on its own. Never the
 * no-reply sender, so a "reply with your documents" always reaches someone.
 */
export async function careersReplyAddress(
  orgId: string,
  settings?: EmailSettingsEffective,
): Promise<string | null> {
  const s = settings ?? (await getOrgEmailSettings(orgId));
  if (s.replyTo) return s.replyTo;
  const [org] = await db
    .select({
      careersEmail: organizations.careersEmail,
      inboxSlug: organizations.inboxSlug,
      slug: organizations.slug,
    })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  if (org?.careersEmail) return org.careersEmail;
  const { inboxAddress } = await import("./local-inbox.server");
  return inboxAddress(org?.inboxSlug ?? org?.slug ?? null);
}

async function resolveReplyTo(
  orgId: string,
  settings: EmailSettingsEffective,
): Promise<string | null> {
  return careersReplyAddress(orgId, settings);
}

/** Marks queued emails of this kind superseded by a newer one for the same applications. */
async function supersedeQueued(
  applicationIds: string[],
  kind: EmailOutboxKind = "stage_update",
): Promise<void> {
  if (!applicationIds.length) return;
  await db
    .update(emailOutbox)
    .set({ status: "suppressed", lastError: `superseded by a newer ${kind.replace(/_/g, " ")}` })
    .where(
      and(
        inArray(emailOutbox.applicationId, applicationIds),
        eq(emailOutbox.kind, kind),
        eq(emailOutbox.status, "queued"),
      ),
    );
}

export interface EnqueueEmailInput {
  orgId: string;
  kind: EmailOutboxKind;
  templateName: string;
  toEmail: string;
  applicationId?: string | null;
  templateData?: Record<string, string | undefined>;
  attachments?: EmailOutboxAttachment[];
  idempotencyKey: string;
  availableAt?: Date;
  /** Park it as `held` until `releaseHeldEmails` (interview confirmations). */
  hold?: boolean;
  /** Something the candidate must know (a moved or cancelled interview): never capped. */
  essential?: boolean;
}

/** Queue held emails whose key starts with this prefix; returns how many. */
export async function releaseHeldEmails(orgId: string, keyPrefix: string): Promise<number> {
  const waiting = await db
    .select({
      id: emailOutbox.id,
      to: emailOutbox.toEmail,
      kind: emailOutbox.kind,
      applicationId: emailOutbox.applicationId,
      key: emailOutbox.idempotencyKey,
      essential: sql<boolean>`${emailOutbox.idempotencyKey} like 'interview-moved:%'`,
    })
    .from(emailOutbox)
    .where(
      and(
        eq(emailOutbox.orgId, orgId),
        eq(emailOutbox.status, "held"),
        sql`${emailOutbox.idempotencyKey} like ${`${keyPrefix.replace(/[%_\\]/g, "\\$&")}%`}`,
      ),
    );
  // The per-candidate cap applies at release.
  const { roundBudgetCheck } = await import("./round-email-budget.server");
  for (const w of waiting) {
    if (!isCandidateMail(w.kind)) continue;
    let reason = await roundBudgetCheck({
      orgId,
      applicationId: w.applicationId,
      kind: w.kind,
      idempotencyKey: w.key,
    });
    if (!reason && !CAP_EXEMPT.has(w.kind) && !w.essential) {
      const n = await candidateMailCounts(orgId, w.to);
      reason = capReason(n.day, n.week);
    }
    if (!reason) continue;
    await db
      .update(emailOutbox)
      .set({ status: "suppressed", lastError: reason })
      .where(and(eq(emailOutbox.orgId, orgId), eq(emailOutbox.id, w.id)));
    await noteCapped(orgId, w.applicationId, w.kind, reason);
  }
  const rows = await db
    .update(emailOutbox)
    .set({ status: "queued", availableAt: new Date() })
    .where(
      and(
        eq(emailOutbox.orgId, orgId),
        eq(emailOutbox.status, "held"),
        sql`${emailOutbox.idempotencyKey} like ${`${keyPrefix.replace(/[%_\\]/g, "\\$&")}%`}`,
      ),
    )
    .returning({ id: emailOutbox.id });
  if (rows.length) void processEmailOutbox().catch(() => {});
  return rows.length;
}

/** Drop held (never sent) emails whose key starts with this prefix. */
export async function dropHeldEmails(orgId: string, keyPrefix: string): Promise<void> {
  await db
    .update(emailOutbox)
    .set({ status: "suppressed" })
    .where(
      and(
        eq(emailOutbox.orgId, orgId),
        eq(emailOutbox.status, "held"),
        sql`${emailOutbox.idempotencyKey} like ${`${keyPrefix.replace(/[%_\\]/g, "\\$&")}%`}`,
      ),
    );
}

export async function enqueueEmail(input: EnqueueEmailInput): Promise<void> {
  const to = input.toEmail.trim().toLowerCase();
  // A CV without an address gets a stand-in one; never "send" to it (it would bounce
  // while the outbox reports it sent).
  if (!to || isPlaceholderEmail(to)) return;

  const settings = await getOrgEmailSettings(input.orgId);
  const toggle = KIND_TOGGLE[input.kind];
  if (!settings.enabled || (toggle && !settings[toggle])) return;

  let status: EmailOutboxStatus = input.hold ? "held" : "queued";
  if (input.kind === "ack") {
    // Public apply endpoint — cap acks per org per hour so abuse lands as
    // suppressed rows instead of a send storm.
    const [ackRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.orgId, input.orgId),
          eq(emailOutbox.kind, "ack"),
          gte(emailOutbox.createdAt, new Date(Date.now() - 3_600_000)),
        ),
      );
    if ((ackRow?.count ?? 0) >= ACK_HOURLY_CAP) status = "suppressed";
  }

  if (REPLACES_QUEUED.has(input.kind) && input.applicationId) {
    await supersedeQueued([input.applicationId], input.kind);
  }

  let capped: string | null = null;
  // The per-round scheduling budget is mandatory: nothing is exempt from it.
  if (status === "queued" && isCandidateMail(input.kind)) {
    const { roundBudgetCheck } = await import("./round-email-budget.server");
    capped = await roundBudgetCheck({ ...input, idempotencyKey: input.idempotencyKey });
    if (capped) status = "suppressed";
  }
  // Held mail (waiting on the panel) is capped when it is released, not now.
  if (
    !capped &&
    status === "queued" &&
    !input.essential &&
    isCandidateMail(input.kind) &&
    !CAP_EXEMPT.has(input.kind)
  ) {
    const n = await candidateMailCounts(input.orgId, to);
    capped = capReason(n.day, n.week);
    if (capped) status = "suppressed";
  }

  const inserted = await db
    .insert(emailOutbox)
    .values({
      orgId: input.orgId,
      applicationId: input.applicationId ?? null,
      kind: input.kind,
      templateName: input.templateName,
      toEmail: to,
      replyTo: await resolveReplyTo(input.orgId, settings),
      templateData: input.templateData ?? {},
      attachments: input.attachments ?? [],
      idempotencyKey: input.idempotencyKey,
      availableAt: input.availableAt ?? new Date(),
      status,
      lastError: capped,
    })
    .onConflictDoNothing({ target: emailOutbox.idempotencyKey })
    .returning({ id: emailOutbox.id });
  if (capped && inserted.length)
    await noteCapped(input.orgId, input.applicationId, input.kind, capped);

  void processEmailOutbox().catch(() => {});
}

export interface StageUpdateEmailRow {
  applicationId: string;
  toEmail: string;
  templateData: Record<string, string | undefined>;
  idempotencyKey: string;
}

/** Batched stage-update enqueue (used by bulk moves and single transitions). */
export async function enqueueStageUpdates(
  rows: StageUpdateEmailRow[],
  ctx: { orgId: string; settings?: EmailSettingsEffective },
): Promise<void> {
  const valid = rows.filter((r) => r.toEmail && r.toEmail.trim() && !isPlaceholderEmail(r.toEmail));
  if (!valid.length) return;

  const settings = ctx.settings ?? (await getOrgEmailSettings(ctx.orgId));
  if (!settings.enabled || !settings.stageEnabled) return;
  const replyTo = await resolveReplyTo(ctx.orgId, settings);

  await supersedeQueued(valid.map((r) => r.applicationId));

  // The per-candidate cap applies to bulk moves too, one recipient at a time.
  const capped = new Map<string, string>();
  for (const to of new Set(valid.map((r) => r.toEmail.trim().toLowerCase()))) {
    const n = await candidateMailCounts(ctx.orgId, to);
    const reason = capReason(n.day, n.week);
    if (reason) capped.set(to, reason);
  }

  const inserted = await db
    .insert(emailOutbox)
    .values(
      valid.map((r) => ({
        orgId: ctx.orgId,
        applicationId: r.applicationId,
        kind: "stage_update" as const,
        templateName: "stage_update",
        toEmail: r.toEmail.trim().toLowerCase(),
        replyTo,
        templateData: r.templateData,
        attachments: [] as EmailOutboxAttachment[],
        idempotencyKey: r.idempotencyKey,
        status: (capped.has(r.toEmail.trim().toLowerCase())
          ? "suppressed"
          : "queued") as EmailOutboxStatus,
        lastError: capped.get(r.toEmail.trim().toLowerCase()) ?? null,
      })),
    )
    .onConflictDoNothing({ target: emailOutbox.idempotencyKey })
    .returning({ applicationId: emailOutbox.applicationId, lastError: emailOutbox.lastError });
  for (const row of inserted)
    if (row.lastError)
      await noteCapped(ctx.orgId, row.applicationId, "stage_update", row.lastError);

  void processEmailOutbox({ max: 50 }).catch(() => {});
}

export interface OutboxRunCounts {
  sent: number;
  suppressed: number;
  failed: number;
  deferred: number;
}

/**
 * Claims up to `max` due rows by pushing available_at forward (crash-safe: an
 * interrupted run simply leaves the row due again), then sends each one.
 */
export async function processEmailOutbox(opts: { max?: number } = {}): Promise<OutboxRunCounts> {
  const max = Math.min(Math.max(opts.max ?? 25, 1), 100);

  const dueIds = db
    .select({ id: emailOutbox.id })
    .from(emailOutbox)
    .where(and(eq(emailOutbox.status, "queued"), lte(emailOutbox.availableAt, new Date())))
    .orderBy(emailOutbox.createdAt)
    .limit(max)
    .for("update", { skipLocked: true });

  const claimed = await db
    .update(emailOutbox)
    .set({ availableAt: new Date(Date.now() + CLAIM_LEASE_MINUTES * 60_000) })
    .where(inArray(emailOutbox.id, dueIds))
    .returning();

  const counts: OutboxRunCounts = { sent: 0, suppressed: 0, failed: 0, deferred: 0 };

  // Row-level security: each email is sent inside its own organisation.
  for (const row of claimed)
    await withOrg(row.orgId, async () => {
      try {
        await sendTemplateEmail(row.templateName, row.toEmail, {
          templateData: row.templateData,
          idempotencyKey: `outbox:${row.id}`,
          orgId: row.orgId,
          ...(row.replyTo ? { replyTo: row.replyTo } : {}),
          ...(row.attachments.length ? { attachments: row.attachments } : {}),
        });
        await db
          .update(emailOutbox)
          .set({ status: "sent", sentAt: new Date(), lastError: null })
          .where(eq(emailOutbox.id, row.id));
        counts.sent++;
      } catch (e) {
        const attempts = row.attempts + 1;
        const isFinal = attempts >= MAX_ATTEMPTS;
        await db
          .update(emailOutbox)
          .set({
            attempts,
            lastError: (e instanceof Error ? e.message : String(e)).slice(0, 500),
            status: isFinal ? "failed" : "queued",
            ...(isFinal
              ? {}
              : { availableAt: new Date(Date.now() + Math.min(2 ** attempts, 60) * 60_000) }),
          })
          .where(eq(emailOutbox.id, row.id));
        if (isFinal) counts.failed++;
        else counts.deferred++;
      }
    });

  return counts;
}
