/**
 * Round negotiations (docs/round-negotiation-plan.md, N1): one live record per
 * candidate round saying where closing its time stands. Derived — never
 * hand-edited — from the tables that hold the truth: the latest slot offer and
 * its panel answers, the booked round and its confirmations, scheduling calls
 * and the coordinator's stop. Every scheduling path calls `touchRound`; the
 * agent tick sweeps recent activity so nothing is missed. In N1 the record
 * drives nothing: it is what the desk, health rules and the plan (N2+) read.
 */
import { and, desc, eq, sql } from "drizzle-orm";

import {
  agentEvents,
  applications,
  interviewConfirmations,
  interviewSlotOffers,
  interviews,
  requisitions,
  roundNegotiations,
  screeningCalls,
  type NegotiationEvent,
} from "../../drizzle/schema";
import { db } from "../server/db";

export type NegotiationStatus = (typeof roundNegotiations.$inferSelect)["status"];

const HOUR = 3600_000;
/** Hours to close a round's time once it needs one (N2 takes it from the hiring SLA). */
export const CLOSE_WITHIN_HOURS = 24;
/** Panel answer window on offered times (interview-confirmations). */
const PANEL_WINDOW_HOURS = 2;
const LIVE = new Set(["pending_scheduling", "scheduled", "rescheduled"]);

export type Derived = {
  status: NegotiationStatus;
  commitment: number;
  proposed: { at: string; by: string }[];
  panel: { email: string; state: string; suggestedAt: string | null; answeredAt: string | null }[];
  candidate: {
    state?: string;
    contactedAt?: string | null;
    via?: string | null;
    lastCall?: string | null;
    answeredAt?: string | null;
  };
  offerId: string | null;
  interviewId: string | null;
  scheduledAt: Date | null;
  nextStep: string | null;
  nextStepDue: Date | null;
  /** When this round started needing a time (for target_by on first open). */
  since: Date;
  note: string;
};

type OfferRow = typeof interviewSlotOffers.$inferSelect;
type RoundRow = typeof interviews.$inferSelect;
type ConfRow = typeof interviewConfirmations.$inferSelect;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/**
 * Pure: the round's state from its latest offer, latest booking, their
 * confirmations, the latest scheduling call and whether the coordinator stopped.
 */
/** When the round's last offer stopped being open: lapsed, or its last answer. */
function offerEnded(x: { offer: OfferRow | null; offerConfs: ConfRow[] }): number | null {
  const o = x.offer;
  if (!o || o.status === "offered") return null;
  if (o.status === "expired") return o.expiresAt.getTime();
  const answered = x.offerConfs
    .map((c) => c.respondedAt?.getTime() ?? 0)
    .reduce((a, b) => Math.max(a, b), 0);
  return answered || null;
}

export function deriveNegotiation(x: {
  stage: string | null;
  roleOpen: boolean;
  level: number;
  offer: OfferRow | null;
  offerConfs: ConfRow[];
  round: RoundRow | null;
  roundConfs: ConfRow[];
  call: { status: string; dueAt: Date | null; updatedAt: Date | null } | null;
  stoppedAt: Date | null;
  missedAt: Date | null;
  now: number;
}): Derived {
  const base = {
    proposed: [] as Derived["proposed"],
    panel: [] as Derived["panel"],
    candidate: {} as Derived["candidate"],
    offerId: x.offer?.id ?? null,
    // A cancelled round is history, not this round's time.
    interviewId: x.round && x.round.status !== "cancelled" ? x.round.id : null,
    scheduledAt: x.round && x.round.status !== "cancelled" ? x.round.scheduledAt : null,
  };
  const since = new Date(
    Math.max(
      x.missedAt?.getTime() ?? 0,
      x.offer?.createdAt.getTime() ?? 0,
      x.round?.createdAt.getTime() ?? 0,
    ) || x.now,
  );
  const lastCall = x.call
    ? `${x.call.status}${x.call.dueAt ? ` (due ${x.call.dueAt.toISOString()})` : ""}`
    : null;
  const panelOf = (rows: ConfRow[]) =>
    rows
      .filter((r) => r.party === "panelist" && r.state !== "superseded")
      .map((r) => ({
        email: r.email,
        state: r.state,
        suggestedAt: iso(r.suggestedAt),
        answeredAt: iso(r.respondedAt),
      }));

  if (!x.roleOpen || x.stage !== `l${x.level}`) {
    const done = x.round?.status === "completed";
    return {
      ...base,
      status: done ? "held" : "abandoned",
      commitment: done ? 4 : 0,
      nextStep: null,
      nextStepDue: null,
      since,
      note: done ? "The round took place." : "The candidate is no longer at this round.",
    };
  }

  // A booked round: how far both sides have accepted the booked time.
  if (x.round && LIVE.has(x.round.status) && x.round.scheduledAt) {
    const at = x.round.scheduledAt.getTime();
    const forTime = x.roundConfs.filter(
      (r) => r.state !== "superseded" && (r.scheduledAt?.getTime() ?? at) === at,
    );
    const panel = panelOf(forTime);
    const cand = forTime.find((r) => r.party === "candidate");
    const panelYes = panel.length > 0 && panel.every((p) => p.state === "accepted");
    const candYes = !cand || cand.state === "accepted";
    const booked = {
      ...base,
      proposed: [{ at: x.round.scheduledAt.toISOString(), by: "booked" }],
      panel,
      candidate: {
        state: cand?.state ?? "booked",
        answeredAt: iso(cand?.respondedAt),
        lastCall,
      },
      since,
    };
    if (panelYes && candYes)
      return {
        ...booked,
        status: "closed",
        commitment: 4,
        nextStep: null,
        nextStepDue: null,
        note: "Both sides accepted the booked time.",
      };
    if (!panelYes)
      return {
        ...booked,
        status: "candidate_agreed",
        commitment: 3,
        nextStep: "panel accepts the booked time",
        nextStepDue: new Date(
          Math.min(
            at - HOUR,
            Math.max(x.round.createdAt.getTime(), ...forTime.map((r) => r.createdAt.getTime())) +
              PANEL_WINDOW_HOURS * HOUR,
          ),
        ),
        note: "Booked; waiting for the panel to accept the time.",
      };
    return {
      ...booked,
      status: "candidate_agreed",
      commitment: 3,
      nextStep: "candidate confirms the booked time",
      nextStepDue: new Date(at - 3 * HOUR),
      note: "Booked; waiting for the candidate to confirm.",
    };
  }

  // The round took place: nothing left to negotiate (the decision is chased
  // elsewhere), unless times are on offer again after it.
  if (
    x.round?.status === "completed" &&
    !(x.offer && x.offer.createdAt.getTime() > x.round.createdAt.getTime())
  ) {
    return {
      ...base,
      status: "held",
      commitment: 4,
      nextStep: null,
      nextStepDue: null,
      since,
      note: "The round took place.",
    };
  }

  // A round placeholder with no time yet, or nothing at all: look at the offer.
  const offerLive = x.offer && x.offer.status === "offered" && x.offer.expiresAt.getTime() > x.now;
  if (x.offer && offerLive) {
    const panel = panelOf(x.offerConfs);
    const proposed = (x.offer.slots ?? []).map((at) => ({ at, by: "coordinator" }));
    if (x.offer.linkEmailedAt || x.call) {
      return {
        ...base,
        status: "panel_agreed",
        commitment: 2,
        proposed: proposed.map((p) => ({ ...p, by: "panel agreed" })),
        panel,
        candidate: {
          state: "asked",
          contactedAt: iso(x.offer.linkEmailedAt),
          via: x.call ? "call" : "email",
          lastCall,
        },
        nextStep: "candidate picks a time",
        // Worked back from the slot: the candidate must pick 2 hours before
        // the earliest time, or the offer's expiry if sooner.
        nextStepDue: new Date(
          Math.min(
            x.offer.expiresAt.getTime(),
            Math.min(...(x.offer.slots ?? []).map((t) => Date.parse(t))) - 2 * HOUR,
          ),
        ),
        since,
        note: "The panel agreed; the candidate has been offered the times.",
      };
    }
    return {
      ...base,
      status: "proposed",
      commitment: 1,
      proposed,
      panel,
      candidate: { state: "not told" },
      nextStep: "panel answers the offered times",
      nextStepDue: new Date(x.offer.createdAt.getTime() + PANEL_WINDOW_HOURS * HOUR),
      since,
      note: "Times proposed; waiting for the panel.",
    };
  }

  // Nothing booked or on offer.
  const stopped = x.stoppedAt && x.stoppedAt.getTime() >= since.getTime() - 1000;
  return {
    ...base,
    status: stopped ? "handed_off" : "seeking",
    commitment: 0,
    panel: x.offer ? panelOf(x.offerConfs) : [],
    candidate: x.offer?.status === "declined" ? { state: "declined the times" } : {},
    nextStep: stopped ? "a person books the time" : "coordinator offers times",
    // The coordinator's clock starts when the last offer ended (lapsed or was
    // answered), not when it was made: an offer that ran its full day must not
    // be overdue the moment it lapses.
    nextStepDue: new Date(
      (stopped ? x.stoppedAt!.getTime() : Math.max(since.getTime(), offerEnded(x) ?? 0)) + 2 * HOUR,
    ),
    since,
    note: stopped
      ? "The coordinator stopped offering; a person must book it."
      : x.offer
        ? `The last offer was ${x.offer.status}; new times are needed.`
        : "The round needs a time.",
  };
}

/** Re-derive and save one round's record. Never throws. */
export async function refreshNegotiation(
  orgId: string,
  applicationId: string,
  level: number,
  now = Date.now(),
): Promise<Derived | null> {
  try {
    const [app] = await db
      .select({ stage: applications.stage, roleStatus: requisitions.status })
      .from(applications)
      .innerJoin(requisitions, eq(requisitions.id, applications.requisitionId))
      .where(and(eq(applications.id, applicationId), eq(applications.orgId, orgId)))
      .limit(1);
    if (!app) return null;
    const [offer] = await db
      .select()
      .from(interviewSlotOffers)
      .where(
        and(
          eq(interviewSlotOffers.orgId, orgId),
          eq(interviewSlotOffers.applicationId, applicationId),
          eq(interviewSlotOffers.level, level),
        ),
      )
      .orderBy(desc(interviewSlotOffers.createdAt))
      .limit(1);
    const rounds = await db
      .select()
      .from(interviews)
      .where(
        and(
          eq(interviews.orgId, orgId),
          eq(interviews.applicationId, applicationId),
          eq(interviews.level, level),
        ),
      )
      .orderBy(desc(interviews.createdAt));
    const round = rounds.find((r) => LIVE.has(r.status)) ?? rounds[0] ?? null;
    const offerConfs = offer
      ? await db
          .select()
          .from(interviewConfirmations)
          .where(
            and(
              eq(interviewConfirmations.orgId, orgId),
              eq(interviewConfirmations.offerId, offer.id),
            ),
          )
      : [];
    const roundConfs = round
      ? await db
          .select()
          .from(interviewConfirmations)
          .where(
            and(
              eq(interviewConfirmations.orgId, orgId),
              eq(interviewConfirmations.interviewId, round.id),
            ),
          )
      : [];
    const [call] = offer
      ? await db
          .select({
            status: screeningCalls.status,
            dueAt: screeningCalls.dueAt,
            updatedAt: screeningCalls.updatedAt,
          })
          .from(screeningCalls)
          .where(and(eq(screeningCalls.orgId, orgId), eq(screeningCalls.slotOfferId, offer.id)))
          .orderBy(desc(screeningCalls.createdAt))
          .limit(1)
      : [];
    const evs = await db
      .select({ type: agentEvents.type, at: sql<Date>`max(${agentEvents.createdAt})` })
      .from(agentEvents)
      .where(
        and(
          eq(agentEvents.orgId, orgId),
          eq(agentEvents.subjectType, "application"),
          eq(agentEvents.subjectId, applicationId),
          sql`${agentEvents.type} in ('interview.time_unagreed', 'interview.missed')`,
          sql`(${agentEvents.payload}->>'level')::int = ${level}`,
        ),
      )
      .groupBy(agentEvents.type);
    const at = (t: string) => {
      const v = evs.find((e) => e.type === t)?.at;
      return v ? new Date(v) : null;
    };
    const d = deriveNegotiation({
      stage: app.stage as string,
      roleOpen: app.roleStatus === "approved" || app.roleStatus === "on_hold",
      level,
      offer: offer ?? null,
      offerConfs,
      round,
      roundConfs,
      call: call ?? null,
      stoppedAt: at("interview.time_unagreed"),
      missedAt: at("interview.missed"),
      now,
    });
    await save(orgId, applicationId, level, d, now);
    return d;
  } catch {
    return null;
  }
}

async function save(orgId: string, applicationId: string, level: number, d: Derived, now: number) {
  const [prev] = await db
    .select()
    .from(roundNegotiations)
    .where(
      and(
        eq(roundNegotiations.orgId, orgId),
        eq(roundNegotiations.applicationId, applicationId),
        eq(roundNegotiations.level, level),
      ),
    )
    .limit(1);
  const ended = d.status === "closed" || d.status === "held" || d.status === "abandoned";
  // Nothing to record for a round that never needed negotiating.
  if (!prev && ended && d.status !== "closed") return;
  const changed =
    !prev ||
    prev.status !== d.status ||
    prev.commitment !== d.commitment ||
    prev.nextStep !== d.nextStep;
  const reopened = prev?.closedAt && !ended;
  const step: NegotiationEvent = {
    at: new Date(now).toISOString(),
    status: d.status,
    commitment: d.commitment,
    note: d.note,
  };
  const history = changed ? [...(prev?.history ?? []), step].slice(-50) : (prev?.history ?? []);
  const openedAt = !prev || reopened ? d.since : prev.openedAt;
  const owner = prev?.ownerEmail ?? (await ownerOf(orgId, applicationId));
  const values = {
    status: d.status,
    commitment: d.commitment,
    proposed: d.proposed,
    panel: d.panel,
    candidate: d.candidate,
    offerId: d.offerId,
    interviewId: d.interviewId,
    scheduledAt: d.scheduledAt,
    nextStep: d.nextStep,
    nextStepDue: d.nextStepDue,
    targetBy:
      !prev || reopened ? new Date(openedAt.getTime() + CLOSE_WITHIN_HOURS * HOUR) : prev.targetBy,
    ownerEmail: owner,
    openedAt,
    closedAt: ended ? (prev?.closedAt ?? new Date(now)) : null,
    history,
    ...(prev && prev.nextStep === d.nextStep ? {} : { nudges: 0, nudgedAt: null }),
    updatedAt: new Date(now),
  };
  await db
    .insert(roundNegotiations)
    .values({ orgId, applicationId, level, ...values })
    .onConflictDoUpdate({
      target: [roundNegotiations.orgId, roundNegotiations.applicationId, roundNegotiations.level],
      set: values,
    });
}

async function ownerOf(orgId: string, applicationId: string): Promise<string | null> {
  try {
    const { deciders } = await import("./interview-reminders.server");
    return (await deciders(orgId, applicationId))[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * Refresh the round a scheduling change touched — by its application and level,
 * an offer or a booked round. Never throws; never blocks the change itself.
 */
export async function touchRound(
  orgId: string,
  ref: { applicationId: string; level: number } | { offerId: string } | { interviewId: string },
): Promise<void> {
  try {
    let key: { applicationId: string; level: number } | undefined;
    if ("applicationId" in ref) key = ref;
    else if ("offerId" in ref) {
      [key] = await db
        .select({
          applicationId: interviewSlotOffers.applicationId,
          level: interviewSlotOffers.level,
        })
        .from(interviewSlotOffers)
        .where(and(eq(interviewSlotOffers.id, ref.offerId), eq(interviewSlotOffers.orgId, orgId)))
        .limit(1);
    } else {
      [key] = await db
        .select({ applicationId: interviews.applicationId, level: interviews.level })
        .from(interviews)
        .where(and(eq(interviews.id, ref.interviewId), eq(interviews.orgId, orgId)))
        .limit(1);
    }
    if (key) await refreshNegotiation(orgId, key.applicationId, key.level);
  } catch {
    /* the record catches up on the next sweep */
  }
}

/**
 * Tick sweep: refresh open records and every round with scheduling activity in
 * the last `minutes` (offers, bookings, answers, calls, the coordinator's
 * events). Returns how many rounds were refreshed.
 */
export async function sweepNegotiations(orgId?: string, minutes = 30): Promise<number> {
  const rows = (await db.execute(sql`
    select distinct org_id, application_id, level from (
      select org_id, application_id, level from round_negotiations
       where closed_at is null
      union all
      select org_id, application_id, level from interview_slot_offers
       where updated_at > now() - make_interval(mins => ${minutes})
      union all
      select org_id, application_id, level from interviews
       where coalesce(completed_at, created_at) > now() - make_interval(mins => ${minutes})
      union all
      select o.org_id, o.application_id, o.level from interview_confirmations k
        join interview_slot_offers o on o.id = k.offer_id
       where coalesce(k.responded_at, k.created_at) > now() - make_interval(mins => ${minutes})
      union all
      select i.org_id, i.application_id, i.level from interview_confirmations k
        join interviews i on i.id = k.interview_id
       where coalesce(k.responded_at, k.created_at) > now() - make_interval(mins => ${minutes})
      union all
      select o.org_id, o.application_id, o.level from screening_calls c
        join interview_slot_offers o on o.id = c.slot_offer_id
       where c.updated_at > now() - make_interval(mins => ${minutes})
      union all
      select e.org_id, e.subject_id::uuid, (e.payload->>'level')::int from agent_events e
       where e.type in ('interview.missed', 'interview.time_unagreed')
         and e.subject_type = 'application'
         and e.created_at > now() - make_interval(mins => ${minutes})
    ) x
    where (${orgId ?? null}::uuid is null or org_id = ${orgId ?? null}::uuid)
      and application_id is not null and level is not null
    limit 500`)) as unknown as { org_id: string; application_id: string; level: number }[];
  let n = 0;
  for (const r of rows) {
    if (await refreshNegotiation(r.org_id, r.application_id, r.level)) n++;
  }
  return n;
}

/**
 * Backfill: a record for every round of an open role whose candidate is at an
 * interview stage (run once on deploy; idempotent).
 */
export async function backfillNegotiations(orgId?: string): Promise<number> {
  const rows = (await db.execute(sql`
    select a.org_id, a.id application_id, substring(a.stage::text from 2)::int level
      from applications a
      join requisitions r on r.id = a.requisition_id and r.org_id = a.org_id
     where r.status in ('approved', 'on_hold')
       and a.stage::text ~ '^l[0-9]+$'
       and (${orgId ?? null}::uuid is null or a.org_id = ${orgId ?? null}::uuid)
       and (exists (select 1 from interviews i where i.application_id = a.id
                     and i.level = substring(a.stage::text from 2)::int)
         or exists (select 1 from interview_slot_offers o where o.application_id = a.id
                     and o.level = substring(a.stage::text from 2)::int))`)) as unknown as {
    org_id: string;
    application_id: string;
    level: number;
  }[];
  let n = 0;
  for (const r of rows) {
    if (await refreshNegotiation(r.org_id, r.application_id, r.level)) n++;
  }
  return n;
}

const STATUS_SAID: Record<string, string> = {
  seeking: "is not booked; no times are out yet",
  proposed: "is not booked; times are with the panel",
  panel_agreed: "is not booked; the panel agreed a time and it is with the candidate",
  candidate_agreed: "is not booked yet; the candidate picked a time the panel has not yet approved",
  closed: "is booked",
  handed_off: "is not booked; the coordinator stopped and it is with the people who decide",
  held: "has been held",
  abandoned: "is no longer being arranged",
};

/**
 * Pure: the round's live record as one desk reply — status, every proposed
 * time, each panellist's answer, how the candidate was reached, when the open
 * offer lapses and what happens next, every time in the org's own zone.
 */
export function describeNegotiation(
  n: Pick<
    typeof roundNegotiations.$inferSelect,
    | "level"
    | "status"
    | "proposed"
    | "panel"
    | "candidate"
    | "scheduledAt"
    | "nextStep"
    | "nextStepDue"
  >,
  x: {
    name: string;
    tz: string;
    now: number;
    offerExpiresAt: Date | null;
    when: (at: string | Date) => string;
  },
): string {
  const lines = [`${x.name}'s L${n.level} ${STATUS_SAID[n.status] ?? n.status}.`];
  // Only a round that stands has a booked time; a missed or held one is history.
  if (n.scheduledAt && n.status === "closed") lines.push(`Booked: ${x.when(n.scheduledAt)}.`);
  if (n.proposed.length)
    lines.push(`Times: ${n.proposed.map((p) => `${x.when(p.at)} (${p.by})`).join("; ")}.`);
  if (n.panel.length)
    lines.push(
      `Panel: ${n.panel
        .map(
          (p) =>
            `${p.email} ${p.state}${p.answeredAt ? ` on ${x.when(p.answeredAt)}` : ""}${
              p.suggestedAt ? `, suggests ${x.when(p.suggestedAt)}` : ""
            }`,
        )
        .join("; ")}.`,
    );
  const c = n.candidate ?? {};
  if (c.state || c.contactedAt) {
    const call = c.lastCall
      ? `; last call: ${c.lastCall.replace(/ \(due [^)]*\)/, "").replace("_", " ")}`
      : "";
    lines.push(
      `Candidate: ${c.state ?? "not told"}${c.contactedAt ? ` since ${x.when(c.contactedAt)}` : ""}${c.via ? ` (via ${c.via})` : ""}${call}.`,
    );
  }
  if (x.offerExpiresAt)
    lines.push(
      x.offerExpiresAt.getTime() <= x.now
        ? `The open offer lapsed at ${x.when(x.offerExpiresAt)}; the coordinator offers new times.`
        : `The offer is open until ${x.when(x.offerExpiresAt)}.`,
    );
  if (n.nextStep && n.status !== "closed" && n.status !== "held")
    lines.push(
      `Next: ${n.nextStep}${n.nextStepDue ? ` (due ${x.when(n.nextStepDue)}${n.nextStepDue.getTime() < x.now ? ", overdue" : ""})` : ""}.`,
    );
  return lines.join("\n");
}

/** The round's live record as a desk reply, or null when none is on record. */
export async function roundStory(
  orgId: string,
  applicationId: string,
  level: number | null,
  name: string,
  tz: string,
): Promise<{ text: string; level: number } | null> {
  const [n] = await db
    .select()
    .from(roundNegotiations)
    .where(
      and(
        eq(roundNegotiations.orgId, orgId),
        eq(roundNegotiations.applicationId, applicationId),
        ...(level ? [eq(roundNegotiations.level, level)] : []),
      ),
    )
    .orderBy(desc(roundNegotiations.updatedAt))
    .limit(1);
  if (!n) return null;
  let offerExpiresAt: Date | null = null;
  if (n.offerId) {
    const [o] = await db
      .select({ status: interviewSlotOffers.status, expiresAt: interviewSlotOffers.expiresAt })
      .from(interviewSlotOffers)
      .where(and(eq(interviewSlotOffers.id, n.offerId), eq(interviewSlotOffers.orgId, orgId)))
      .limit(1);
    if (o?.status === "offered") offerExpiresAt = o.expiresAt;
  }
  const { localWhen } = await import("./local-time");
  const text = describeNegotiation(n, {
    name,
    tz,
    now: Date.now(),
    offerExpiresAt,
    when: (at) => localWhen(at, tz),
  });
  return { text, level: n.level };
}
