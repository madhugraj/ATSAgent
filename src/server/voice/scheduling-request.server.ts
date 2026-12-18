/**
 * When a scheduling call may be placed, and arranging it
 * (docs/voice-scheduling-call-plan.md). Voice goes first: offering times
 * arranges the call at once (`offerSlotsCore`, callFirst) and the e-mailed link
 * is held until the call ends without a booking. Every rule is checked here, by
 * the system — never left to the agent:
 *  - scheduling calls switched on, and calls can be placed (line + voice key);
 *  - an open offer for the candidate with at least one time still four hours
 *    or more away;
 *  - an Indian mobile on file, and the candidate has not opted out of AI calls;
 *  - one scheduling call per offer, and one conversation per round (after the
 *    assistant has spoken with them about a round, later times go by e-mail).
 * There is no e-mail wait: a call is placed as soon as it is allowed.
 */
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";

import { applications, candidates, interviewSlotOffers, screeningCalls } from "@db/schema";
import { writeAudit } from "../audit";
import { db } from "../db";
import { dialNumber } from "./phone";
import { nextWindowStart } from "./schedule";
import { phoneScreeningPolicyOf, phoneScreeningReadiness } from "./settings.server";

type InterviewSlotOffer = typeof interviewSlotOffers.$inferSelect;

const HOUR = 3_600_000;
/** A call is worth placing only while a time at least this far ahead is left to book. */
export const CALL_MIN_LEAD_MS = 4 * HOUR;
const TERMINAL = ["rejected", "hired", "joined", "withdrawn", "no_show"];

export type SchedulingCheck =
  | {
      ok: true;
      offer: InterviewSlotOffer;
      candidateId: string;
      requisitionId: string;
      /** A repeat offer (an earlier one for this round was declined or expired). */
      repeat: boolean;
    }
  | { ok: false; reason: string };

export async function checkSchedulingCall(
  orgId: string,
  applicationId: string,
  now = Date.now(),
  /** A person on the team may call again about a round already spoken about (agents never may). */
  opts: {
    byPerson?: boolean;
    /**
     * The system's one reminder call for these times (0092): the e-mailed link has
     * gone unanswered, so one more call is allowed even after an earlier call or a
     * conversation about the round — never a second reminder.
     */
    reminder?: boolean;
  } = {},
): Promise<SchedulingCheck> {
  {
    const { agentGranted, NOT_GRANTED_MESSAGE } = await import("../agents/grants.server");
    if (!(await agentGranted(orgId, "scheduling_call")))
      return { ok: false, reason: NOT_GRANTED_MESSAGE };
  }
  const policy = await phoneScreeningPolicyOf(orgId);
  if (!policy.schedulingEnabled)
    return { ok: false, reason: "Scheduling calls are switched off for this organisation." };
  const ready = await phoneScreeningReadiness(orgId);
  if (!ready.enabled)
    return { ok: false, reason: "Phone calls are switched off for this organisation." };
  if (!ready.phoneLine)
    return { ok: false, reason: "The voice worker with its phone line is not running right now." };
  if (!ready.voice)
    return { ok: false, reason: "The organisation has not stored an AI voice key yet." };

  const [app] = await db
    .select({
      stage: applications.stage,
      candidateId: applications.candidateId,
      requisitionId: applications.requisitionId,
      phone: candidates.phone,
      optedOut: candidates.aiCallOptOutAt,
    })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .where(and(eq(applications.id, applicationId), eq(applications.orgId, orgId)))
    .limit(1);
  if (!app) return { ok: false, reason: "Application not found." };
  if (TERMINAL.includes(app.stage))
    return { ok: false, reason: `The candidate is ${app.stage.replace(/_/g, " ")}.` };
  if (app.optedOut)
    return {
      ok: false,
      reason: "The candidate asked not to be called by the AI assistant — the e-mail link stands.",
    };
  if (!dialNumber(app.phone))
    return { ok: false, reason: "The candidate has no Indian mobile number on file." };

  const [offer] = await db
    .select()
    .from(interviewSlotOffers)
    .where(
      and(
        eq(interviewSlotOffers.orgId, orgId),
        eq(interviewSlotOffers.applicationId, applicationId),
        eq(interviewSlotOffers.status, "offered"),
        sql`${interviewSlotOffers.expiresAt} > ${new Date(now).toISOString()}::timestamptz`,
      ),
    )
    .orderBy(desc(interviewSlotOffers.createdAt))
    .limit(1);
  if (!offer)
    return {
      ok: false,
      reason: "No interview times are waiting for this candidate — offer times first.",
    };
  {
    const { interviewConfirmations } = await import("@db/schema");
    const [waiting] = await db
      .select({ id: interviewConfirmations.id })
      .from(interviewConfirmations)
      .where(
        and(
          eq(interviewConfirmations.orgId, orgId),
          eq(interviewConfirmations.offerId, offer.id),
          sql`${interviewConfirmations.state} in ('pending','declined')`,
        ),
      )
      .limit(1);
    if (waiting)
      return {
        ok: false,
        reason: "The panel has not agreed these times yet, so the candidate is not contacted.",
      };
  }
  // Only for the round they are in (an older offer for a later round is never called about).
  const { roundNotYet } = await import("@/lib/slot-offers.server");
  const notYet = roundNotYet(app.stage, offer.level);
  if (notYet) return { ok: false, reason: notYet };
  if (!offer.slots.some((s) => new Date(s).getTime() >= now + CALL_MIN_LEAD_MS))
    return {
      ok: false,
      reason:
        "Every offered time is less than four hours away — too close for a call; a person can phone them.",
    };

  const [already] = await db
    .select({ id: screeningCalls.id })
    .from(screeningCalls)
    .where(
      and(
        eq(screeningCalls.orgId, orgId),
        eq(screeningCalls.slotOfferId, offer.id),
        ne(screeningCalls.status, "cancelled"),
        // A reminder is blocked only by an earlier reminder (or a call still waiting).
        opts.reminder
          ? sql`(${screeningCalls.reminder} or ${screeningCalls.status} in ('approved', 'callback', 'no_answer', 'dialling', 'in_progress'))`
          : sql`true`,
      ),
    )
    .limit(1);
  if (already && opts.reminder)
    return { ok: false, reason: "A reminder call was already arranged for these times." };
  if (already)
    return { ok: false, reason: "A scheduling call was already arranged for these times." };

  // Mandatory budget: one scheduling call per round, placed or not answered —
  // never a reminder call or a second call by an agent. A person may decide to.
  const [placed] = await db
    .select({ id: screeningCalls.id })
    .from(screeningCalls)
    .innerJoin(interviewSlotOffers, eq(interviewSlotOffers.id, screeningCalls.slotOfferId))
    .where(
      and(
        eq(screeningCalls.orgId, orgId),
        eq(screeningCalls.applicationId, applicationId),
        eq(screeningCalls.purpose, "scheduling"),
        eq(interviewSlotOffers.level, offer.level),
        ne(screeningCalls.status, "cancelled"),
      ),
    )
    .limit(1);
  if (placed && !opts.byPerson)
    return {
      ok: false,
      reason: "This round already had its one scheduling call; the e-mailed times stand.",
    };

  // One conversation per round: once the assistant has spoken with them about it,
  // later times go by e-mail only (no call → decline → re-offer → call loop).
  const [spoken] = await db
    .select({ id: screeningCalls.id })
    .from(screeningCalls)
    .innerJoin(interviewSlotOffers, eq(interviewSlotOffers.id, screeningCalls.slotOfferId))
    .where(
      and(
        eq(screeningCalls.orgId, orgId),
        eq(screeningCalls.applicationId, applicationId),
        eq(screeningCalls.purpose, "scheduling"),
        eq(interviewSlotOffers.level, offer.level),
        sql`${screeningCalls.consentAt} is not null`,
      ),
    )
    .limit(1);
  // An agent never calls again about a round; a person on the team may decide to.
  if (spoken && !opts.byPerson && !opts.reminder)
    return {
      ok: false,
      reason: "The assistant already spoke with them about this round; these times go by e-mail.",
    };

  const [earlier] = await db
    .select({ id: interviewSlotOffers.id })
    .from(interviewSlotOffers)
    .where(
      and(
        eq(interviewSlotOffers.orgId, orgId),
        eq(interviewSlotOffers.applicationId, applicationId),
        eq(interviewSlotOffers.level, offer.level),
        inArray(interviewSlotOffers.status, ["declined", "expired"]),
        ne(interviewSlotOffers.id, offer.id),
      ),
    )
    .limit(1);
  const repeat = Boolean(earlier);
  return {
    ok: true,
    offer,
    candidateId: app.candidateId,
    requisitionId: app.requisitionId,
    repeat,
  };
}

/**
 * Up to three more times free for the interviewer(s), at least a day ahead and
 * after the candidate's earlier round, not already offered.
 */
export async function findAlternates(
  _orgId: string,
  _offer: InterviewSlotOffer,
  _now = Date.now(),
): Promise<string[]> {
  // Silence is never a yes: a calendar that looks free is not the panel
  // agreeing. A call offers only the offer's own times (each one the whole
  // panel ticked); when none suit, the candidate's words go back to the team.
  return [];
}

/**
 * Arrange the call (status approved — a person approved it, or the request was
 * pre-approved), due at the next moment inside the calling window, with its
 * alternates checked now. Audited `scheduling_call.requested`.
 */
export async function requestSchedulingCall(input: {
  orgId: string;
  applicationId: string;
  requestedBy: string | null;
  requestedRunId: string | null;
  actor: string;
  now?: number;
  /** A person on the team arranged it (may call again about a round already spoken about). */
  byPerson?: boolean;
  /** Arranged by offering the times: the call goes first, the link is held. */
  callFirst?: boolean;
}): Promise<{ callId: string; dueAt: Date; options: number }> {
  const now = input.now ?? Date.now();
  const check = await checkSchedulingCall(input.orgId, input.applicationId, now, {
    byPerson: Boolean(input.byPerson),
  });
  if (!check.ok) throw new Error(check.reason);
  const alternates = await findAlternates(input.orgId, check.offer, now);
  const policy = await phoneScreeningPolicyOf(input.orgId);
  const { getOrgEmailSettings } = await import("@/lib/email-outbox.server");
  const tz = (await getOrgEmailSettings(input.orgId)).timezone;
  const dueAt = nextWindowStart(now, policy, tz);
  const [row] = await db
    .insert(screeningCalls)
    .values({
      orgId: input.orgId,
      candidateId: check.candidateId,
      applicationId: input.applicationId,
      requisitionId: check.requisitionId,
      purpose: "scheduling",
      slotOfferId: check.offer.id,
      alternates,
      requestedRunId: input.requestedRunId,
      requestedBy: input.requestedBy,
      status: "approved",
      dueAt,
    })
    .returning({ id: screeningCalls.id });
  await writeAudit({
    actor: input.actor,
    actorUserId: input.requestedBy,
    orgId: input.orgId,
    action: "scheduling_call.requested",
    entityType: "screening_call",
    entityId: row!.id,
    detail: {
      applicationId: input.applicationId,
      offerId: check.offer.id,
      alternates: alternates.length,
      repeat: check.repeat,
      byPerson: Boolean(input.byPerson),
      callFirst: Boolean(input.callFirst),
      dueAt: dueAt.toISOString(),
    },
  });
  return { callId: row!.id, dueAt, options: check.offer.slots.length + alternates.length };
}

/**
 * Recovery trigger: an open offer whose link was e-mailed because no call could
 * be placed when the times were offered (the phone line was down, calls were
 * off…) and that has had no call since — once a call is possible, raise
 * `interview.slots_no_reply` (once per offer) so the Interview coordinator asks
 * for it. Run by the agent tick.
 */
export async function raiseUnansweredOffers(now = Date.now(), orgId?: string): Promise<number> {
  const rows = (await db.execute(sql`
    select o.id, o.org_id, o.application_id, o.level
    from interview_slot_offers o
    join phone_screening_settings s on s.org_id = o.org_id
    where o.status = 'offered'
      and o.link_emailed_at is not null
      and s.enabled and s.scheduling_enabled
      ${orgId ? sql`and o.org_id = ${orgId}` : sql``}
      and o.expires_at > ${new Date(now).toISOString()}::timestamptz
      and not exists (select 1 from screening_calls c where c.slot_offer_id = o.id and c.status <> 'cancelled')
      -- Not while the panel has yet to agree the times.
      and not exists (
        select 1 from interview_confirmations k
        where k.offer_id = o.id and k.state in ('pending','declined'))
      and not exists (
        select 1 from agent_events e
        where e.org_id = o.org_id and e.type = 'interview.slots_no_reply'
          and e.payload ->> 'offerId' = o.id::text)
    limit 50`)) as unknown as {
    id: string;
    org_id: string;
    application_id: string;
    level: number;
  }[];
  const { emitAgentEvent } = await import("../agents/events");
  let raised = 0;
  for (const r of rows) {
    // Only offers a call could now help (a dialable candidate, calls possible…).
    const c = await checkSchedulingCall(r.org_id, r.application_id, now);
    if (!c.ok) continue;
    await emitAgentEvent({
      orgId: r.org_id,
      type: "interview.slots_no_reply",
      subjectType: "application",
      subjectId: r.application_id,
      actorUserId: null,
      payload: { applicationId: r.application_id, offerId: r.id, level: r.level },
    });
    raised++;
  }
  return raised;
}

/** The e-mailed times unanswered this long → one reminder call (0092). */
export const REMINDER_CALL_AFTER_HOURS = 3;

/**
 * Reminder calls (0092): an open offer whose link was e-mailed at least
 * REMINDER_CALL_AFTER_HOURS ago and is still unanswered gets one more
 * scheduling call — even when the assistant already spoke with the candidate
 * about the round (the times went by e-mail after that call) — once per offer.
 * Every other rule of `checkSchedulingCall` holds. Run by the agent tick.
 */
export async function remindUnansweredOffers(orgId?: string, now = Date.now()): Promise<number> {
  const rows = (await db.execute(sql`
    select o.id, o.org_id, o.application_id
    from interview_slot_offers o
    join phone_screening_settings s on s.org_id = o.org_id
    where o.status = 'offered'
      and o.link_emailed_at is not null
      and o.link_emailed_at <= ${new Date(now - REMINDER_CALL_AFTER_HOURS * HOUR).toISOString()}::timestamptz
      and s.enabled and s.scheduling_enabled
      ${orgId ? sql`and o.org_id = ${orgId}` : sql``}
      and o.expires_at > ${new Date(now).toISOString()}::timestamptz
      and not exists (select 1 from screening_calls c where c.slot_offer_id = o.id and c.reminder)
    limit 50`)) as unknown as { id: string; org_id: string; application_id: string }[];
  let arranged = 0;
  for (const r of rows) {
    const c = await checkSchedulingCall(r.org_id, r.application_id, now, { reminder: true });
    if (!c.ok || c.offer.id !== r.id) continue;
    try {
      const alternates = await findAlternates(r.org_id, c.offer, now);
      const policy = await phoneScreeningPolicyOf(r.org_id);
      const { getOrgEmailSettings } = await import("@/lib/email-outbox.server");
      const dueAt = nextWindowStart(now, policy, (await getOrgEmailSettings(r.org_id)).timezone);
      const [row] = await db
        .insert(screeningCalls)
        .values({
          orgId: r.org_id,
          candidateId: c.candidateId,
          applicationId: r.application_id,
          requisitionId: c.requisitionId,
          purpose: "scheduling",
          slotOfferId: r.id,
          alternates,
          reminder: true,
          requestedBy:
            c.offer.createdBy ??
            (await (await import("./confirm-calls.server")).principalOf(r.org_id)),
          status: "approved",
          dueAt,
        })
        .returning({ id: screeningCalls.id });
      await writeAudit({
        actor: "system:scheduling-reminder",
        orgId: r.org_id,
        action: "scheduling_call.requested",
        entityType: "screening_call",
        entityId: row!.id,
        detail: {
          applicationId: r.application_id,
          offerId: r.id,
          reminder: true,
          dueAt: dueAt.toISOString(),
        },
      });
      arranged++;
    } catch {
      /* one offer never stops the sweep */
    }
  }
  return arranged;
}
