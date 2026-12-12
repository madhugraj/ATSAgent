/**
 * Mandatory scheduling budget per interview round (one application, one
 * level), enforced in the outbox so no agent or job can exceed it:
 *   - 1 booking email (the pick-a-time link or the invite, never both),
 *   - 1 reschedule email (a new link, a new invite or the "moved" notice),
 *   - reminders only 24 hours and 2 hours before, at most 2 per round.
 * Anything over is stored suppressed, never sent, and reported on the desk.
 * Server-only.
 */
import { and, desc, eq, gte, inArray } from "drizzle-orm";

import { db } from "../server/db";
import {
  emailOutbox,
  interviewSlotOffers,
  interviews,
  roundNegotiations,
  type EmailOutboxKind,
} from "@db/schema";

export const ROUND_BOOKING_EMAILS = 2; // 1 booking + 1 reschedule
export const ROUND_REMINDERS = 2; // 24 h and 2 h before
/** The budget started fresh when it shipped: earlier mail does not count. */
export const BUDGET_EPOCH = new Date("2026-12-12T10:00:00Z");
const PICK_REASON_START = "budget: picked from the link —";

type Kind = "booking" | "reminder";
const PREFIX: Record<string, Kind> = {
  "interview-slots": "booking",
  "interview-invite": "booking",
  "interview-moved": "booking",
  "interview-reminder": "reminder",
};

/** Which budget an email draws on and the record its key names (pure). */
export function budgetOf(
  kind: EmailOutboxKind,
  key: string,
): { kind: Kind; prefix: string; id: string } | null {
  if (!["interview_slots", "interview_invite", "interview_reminder"].includes(kind)) return null;
  const [prefix, id] = key.split(":");
  const k = prefix ? PREFIX[prefix] : undefined;
  return k && id ? { kind: k, prefix: prefix!, id } : null;
}

/** Why this budget is spent (pure), or null while it is not. */
export function roundBudgetReason(kind: Kind, used: number, level: number): string | null {
  if (kind === "booking" && used >= ROUND_BOOKING_EMAILS)
    return `budget: the L${level} round already had its booking and reschedule emails`;
  if (kind === "reminder" && used >= ROUND_REMINDERS)
    return `budget: the L${level} round already had its 24-hour and 2-hour reminders`;
  return null;
}

async function levelsFor(
  orgId: string,
  refs: { prefix: string; id: string }[],
): Promise<Map<string, number>> {
  const uuid = /^[0-9a-f-]{36}$/i;
  const offerIds = refs
    .filter((r) => r.prefix === "interview-slots" && uuid.test(r.id))
    .map((r) => r.id);
  const iids = refs
    .filter((r) => r.prefix !== "interview-slots" && uuid.test(r.id))
    .map((r) => r.id);
  const out = new Map<string, number>();
  if (offerIds.length)
    for (const o of await db
      .select({ id: interviewSlotOffers.id, level: interviewSlotOffers.level })
      .from(interviewSlotOffers)
      .where(and(eq(interviewSlotOffers.orgId, orgId), inArray(interviewSlotOffers.id, offerIds))))
      out.set(o.id, o.level);
  if (iids.length)
    for (const i of await db
      .select({ id: interviews.id, level: interviews.level })
      .from(interviews)
      .where(and(eq(interviews.orgId, orgId), inArray(interviews.id, iids))))
      out.set(i.id, i.level);
  return out;
}

/** The reason this email breaks the round budget, or null when it may go. */
export async function roundBudgetCheck(input: {
  orgId: string;
  applicationId?: string | null;
  kind: EmailOutboxKind;
  idempotencyKey: string;
}): Promise<string | null> {
  const me = budgetOf(input.kind, input.idempotencyKey);
  if (!me || !input.applicationId) return null;
  const earlier = await db
    .select({
      kind: emailOutbox.kind,
      key: emailOutbox.idempotencyKey,
      status: emailOutbox.status,
      err: emailOutbox.lastError,
      at: emailOutbox.createdAt,
    })
    .from(emailOutbox)
    .where(
      and(
        eq(emailOutbox.orgId, input.orgId),
        eq(emailOutbox.applicationId, input.applicationId),
        inArray(emailOutbox.kind, ["interview_slots", "interview_invite", "interview_reminder"]),
        // Held invites count once released (they may still be dropped); a
        // blocked pick confirmation marks the round as booked.
        inArray(emailOutbox.status, ["queued", "sent", "suppressed"]),
        gte(emailOutbox.createdAt, BUDGET_EPOCH),
      ),
    );
  const all = earlier.filter((e) => e.key !== input.idempotencyKey);
  // The budget restarts with each scheduling cycle: a round cancelled or
  // missed opens a new negotiation for that level.
  const mine = await levelsFor(input.orgId, [me]);
  const myLevel = mine.get(me.id);
  if (myLevel === undefined) return null;
  const [cycle] = await db
    .select({ openedAt: roundNegotiations.openedAt })
    .from(roundNegotiations)
    .where(
      and(
        eq(roundNegotiations.orgId, input.orgId),
        eq(roundNegotiations.applicationId, input.applicationId),
        eq(roundNegotiations.level, myLevel),
      ),
    )
    .orderBy(desc(roundNegotiations.openedAt))
    .limit(1);
  const since = cycle?.openedAt && cycle.openedAt > BUDGET_EPOCH ? cycle.openedAt : BUDGET_EPOCH;
  const others = all.filter((e) => e.at >= since);
  const pickMarks = others
    .filter((e) => e.status === "suppressed" && e.err?.startsWith(PICK_REASON_START))
    .map((e) => budgetOf(e.kind, e.key))
    .filter((b): b is NonNullable<typeof b> => b !== null);
  const refs = others
    .filter((e) => e.status !== "suppressed")
    .map((e) => budgetOf(e.kind, e.key))
    .filter((b): b is NonNullable<typeof b> => b !== null);
  const levels = await levelsFor(input.orgId, [...refs, ...pickMarks, me]);
  const level = levels.get(me.id);
  if (level === undefined) return null;
  const round = refs.filter((r) => levels.get(r.id) === level);
  // Strict 1 + 1: a time picked from the e-mailed link gets no separate
  // confirmation — the link was the round's booking email.
  if (
    me.prefix === "interview-invite" &&
    round.some((r) => r.prefix === "interview-slots") &&
    !round.some((r) => r.prefix === "interview-invite") &&
    !pickMarks.some((r) => levels.get(r.id) === level)
  )
    return `${PICK_REASON_START} the L${level} booking already went as the pick-a-time link, so no separate confirmation`;
  const used = round.filter((r) => r.kind === me.kind).length;
  return roundBudgetReason(me.kind, used, level);
}
