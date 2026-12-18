/**
 * Candidate self-scheduling (docs/agentic-plan.md §13.4). An offer is a few
 * interview times for one round with one interviewer; the candidate opens a
 * private link (/schedule/<token>) and picks one. Only then is the round
 * booked — meeting link, the candidate's invite and the interviewer's brief —
 * through the same scheduling core as the Interviews page. "None of these
 * work" is recorded with the candidate's words; unanswered offers expire.
 *
 * The token is the only key on the public side: it reveals the round, the
 * role, the organisation, the interviewer's name and the times — nothing else
 * about the candidate or the organisation.
 */
import { and, desc, eq, gt, inArray, lt, sql, type SQL } from "drizzle-orm";

import { interviewWith } from "./interview-with";

import { db } from "../server/db";
import {
  applications,
  candidates,
  interviewSlotOffers,
  interviews,
  orgMembers,
  organizations,
  requisitions,
  sourceIntegrations,
} from "@db/schema";
import { env } from "../server/env";
import { writeAudit } from "../server/audit";

export const SLOT_OFFER = {
  minSlots: 2,
  maxSlots: 5,
  /** A slot must start at least this far ahead when offered (hours). */
  leadHours: 12,
  /** …and when picked (hours). */
  pickLeadHours: 2,
  /** How long the link works at most (hours) — never past the first slot; the hiring SLA closes the slot within a day. */
  expiresHours: 24,
} as const;

export type OfferInput = {
  applicationId: string;
  level: number;
  interviewerEmail: string;
  slots: string[];
  durationMins: number;
  mode: "online" | "onsite" | "phone";
  meetingProvider?: "zoom" | "google_meet" | "teams" | undefined;
  agenda?: string | undefined;
  /** Further interviewers on the panel (active members or directory panelists). */
  panelEmails?: string[] | undefined;
};

const site = () => env.PUBLIC_SITE_URL.replace(/\/$/, "");

type MeetingProvider = "zoom" | "google_meet" | "teams";

/**
 * The meeting provider an online round uses when none was named: the one the
 * organisation has connected (Teams first, then Google Meet, then Zoom), or
 * null when none is — then the round is booked without a link.
 */
export async function connectedMeetingProvider(orgId: string): Promise<MeetingProvider | null> {
  const rows = await db
    .select({
      provider: sourceIntegrations.provider,
      enabled: sourceIntegrations.enabled,
      ready: sourceIntegrations.hasCredentials,
    })
    .from(sourceIntegrations)
    .where(
      and(
        eq(sourceIntegrations.orgId, orgId),
        inArray(sourceIntegrations.provider, ["teams", "google_meet", "zoom"]),
      ),
    );
  for (const p of ["teams", "google_meet", "zoom"] as const)
    if (rows.some((r) => r.provider === p && r.enabled && r.ready)) return p;
  return null;
}

/**
 * Offer interview times: each panelist agrees them first, then the AI
 * scheduling call goes to the candidate and the private link is e-mailed if
 * that call does not book (or cannot happen).
 */
export async function offerSlotsCore(
  orgId: string,
  by: { userId: string | null; runId: string | null },
  input: OfferInput,
): Promise<Awaited<ReturnType<typeof offerSlotsCoreImpl>>> {
  const r = await offerSlotsCoreImpl(orgId, by, input);
  const { touchRound } = await import("./round-negotiation.server");
  await touchRound(orgId, { offerId: r.offerId });
  return r;
}

async function offerSlotsCoreImpl(
  orgId: string,
  by: { userId: string | null; runId: string | null },
  input: OfferInput,
): Promise<{
  offerId: string;
  slots: string[];
  expiresAt: string;
  checkedWith: string | null;
  /**
   * `panel`: waiting for every panelist to agree the times; then the candidate
   * is contacted voice first (the AI call, else the e-mailed link).
   */
  via: "call" | "email" | "panel";
  callDueAt: string | null;
  /** Why no call went first (the link was e-mailed instead). */
  callRefused: string | null;
}> {
  const slots = [
    ...new Set(
      input.slots
        .map((x) => new Date(x))
        .filter((d) => !Number.isNaN(d.getTime()))
        .map((d) => d.toISOString()),
    ),
  ]
    .map((x) => new Date(x))
    .sort((a, b) => a.getTime() - b.getTime());
  if (slots.length < SLOT_OFFER.minSlots || slots.length > SLOT_OFFER.maxSlots)
    throw new Error(`Offer ${SLOT_OFFER.minSlots}–${SLOT_OFFER.maxSlots} distinct valid times.`);
  const now = Date.now();
  if (slots.some((d) => d.getTime() < now + SLOT_OFFER.leadHours * 3600_000))
    throw new Error(`Every time must be at least ${SLOT_OFFER.leadHours} hours ahead.`);
  if (slots.some((d) => d.getTime() > now + 60 * 864e5))
    throw new Error("Offer times within the next 60 days.");
  const { activeInterviewer } = await import("./panelists.server");
  const member = await activeInterviewer(orgId, input.interviewerEmail);
  if (!member)
    throw new Error(
      `${input.interviewerEmail} is not an active member of the organisation or in its panel directory — add them on the Team page (Panel directory) first.`,
    );
  const panel: { name: string | null; email: string }[] = [];
  for (const e of [...new Set((input.panelEmails ?? []).map((x) => x.trim().toLowerCase()))]) {
    if (e === member.email) continue;
    const m = await activeInterviewer(orgId, e);
    if (!m)
      throw new Error(
        `Panel members must be active members of the organisation or in its panel directory: ${e}.`,
      );
    panel.push(m);
  }
  if (panel.length > 2) throw new Error("A panel has at most three interviewers.");
  const [app] = await db
    .select({
      id: applications.id,
      candidateName: candidates.fullName,
      candidateEmail: candidates.email,
      jobTitle: requisitions.title,
      orgName: organizations.name,
    })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(requisitions, eq(requisitions.id, applications.requisitionId))
    .innerJoin(organizations, eq(organizations.id, applications.orgId))
    .where(and(eq(applications.id, input.applicationId), eq(applications.orgId, orgId)))
    .limit(1);
  if (!app) throw new Error("Application not found.");
  if (!app.candidateEmail) throw new Error("The candidate has no email address.");
  // One ask at a time: an agent never puts a second set of times out while
  // one is still open for the round (two triggers at once sent the panel two
  // "times to agree" emails a minute apart). A person may still replace it.
  if (by.runId) {
    const [open] = await db
      .select({ id: interviewSlotOffers.id, createdAt: interviewSlotOffers.createdAt })
      .from(interviewSlotOffers)
      .where(
        and(
          eq(interviewSlotOffers.orgId, orgId),
          eq(interviewSlotOffers.applicationId, input.applicationId),
          eq(interviewSlotOffers.level, input.level),
          eq(interviewSlotOffers.status, "offered"),
          gt(interviewSlotOffers.expiresAt, new Date()),
        ),
      )
      .limit(1);
    if (open)
      throw new Error(
        `Times are already out for this L${input.level} round (offered ${open.createdAt.toISOString()}); wait for the panel's answer instead of offering again.`,
      );
  }
  {
    const [st] = await db
      .select({ stage: applications.stage })
      .from(applications)
      .where(eq(applications.id, app.id))
      .limit(1);
    const { screeningOnRecord } = await import("./pipeline.server");
    if (st && !/^l[123]$/.test(st.stage) && !(await screeningOnRecord(orgId, app.id)))
      throw new Error(
        "No screening is on record for this candidate. Screen them first, or a person moves them into the interview round with a reason.",
      );
  }
  {
    const [st] = await db
      .select({ stage: applications.stage })
      .from(applications)
      .where(eq(applications.id, app.id))
      .limit(1);
    const why = roundNotYet(st?.stage ?? "", input.level);
    if (why) throw new Error(why);
  }

  // Every offered time must still be free for the interviewer, and after the
  // candidate's earlier rounds.
  const { isFree, busyFor, assertAfterEarlierRounds } =
    await import("./calendar-availability.server");
  await assertAfterEarlierRounds(orgId, app.id, input.level, slots);
  const taken: string[] = [];
  for (const d of slots) {
    for (const who of [member.email, ...panel.map((p) => p.email)]) {
      const f = await isFree(orgId, who, d.toISOString(), input.durationMins);
      if (!f.free) {
        taken.push(`${d.toISOString()} (${who}: ${f.reason})`);
        break;
      }
    }
  }
  if (taken.length)
    throw new Error(`These times are not free: ${taken.join("; ")}. Use find_interview_slots.`);
  const probe = await busyFor(orgId, [member.email], slots[0]!, slots[0]!);

  // A newer offer replaces an open one for the same round — and its e-mail, if it
  // has not gone out yet, is withdrawn (its link would no longer work).
  const replaced = await db
    .update(interviewSlotOffers)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(
      and(
        eq(interviewSlotOffers.orgId, orgId),
        eq(interviewSlotOffers.applicationId, app.id),
        eq(interviewSlotOffers.level, input.level),
        eq(interviewSlotOffers.status, "offered"),
      ),
    )
    .returning({ id: interviewSlotOffers.id });
  await withdrawOfferEmails(
    orgId,
    replaced.map((r) => r.id),
  );
  const expiresAt = new Date(
    Math.min(
      now + SLOT_OFFER.expiresHours * 3600_000,
      slots[0]!.getTime() - SLOT_OFFER.pickLeadHours * 3600_000,
    ),
  );
  const token = `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, "");
  const [offer] = await db
    .insert(interviewSlotOffers)
    .values({
      orgId,
      applicationId: app.id,
      level: input.level,
      interviewerName: member.name ?? null,
      interviewerEmail: member.email.toLowerCase(),
      durationMins: input.durationMins,
      mode: input.mode,
      meetingProvider:
        input.meetingProvider ??
        (input.mode === "online" ? await connectedMeetingProvider(orgId) : null),
      agenda: input.agenda?.trim() || null,
      panel,
      slots: slots.map((d) => d.toISOString()),
      token,
      expiresAt,
      createdBy: by.userId,
      agentRunId: by.runId,
    })
    .returning({ id: interviewSlotOffers.id });

  // The panel agrees the times first (interview-confirmations.server.ts); only
  // then is the candidate contacted — voice first (contactCandidate).
  const { askPanelAboutOffer } = await import("./interview-confirmations.server");
  await askPanelAboutOffer(orgId, {
    id: offer!.id,
    level: input.level,
    durationMins: input.durationMins,
    slots,
    applicationId: app.id,
    people: [{ name: member.name ?? null, email: member.email }, ...panel],
  });
  await writeAudit({
    actor: by.runId ? `agent:interview:${by.runId}` : `user:${by.userId ?? "?"}`,
    actorUserId: by.userId,
    orgId,
    action: "interview.slots_offered",
    entityType: "application",
    entityId: app.id,
    detail: { offerId: offer!.id, level: input.level, slots: slots.length, via: "panel" },
  });
  return {
    offerId: offer!.id,
    slots: slots.map((d) => d.toISOString()),
    expiresAt: expiresAt.toISOString(),
    checkedWith: probe.source,
    via: "panel",
    callDueAt: null,
    callRefused: null,
  };
}

/**
 * Once the panel has agreed the times: voice first — the AI scheduling call
 * goes out now and the e-mailed link is held until that call ends without a
 * booking. When no call can be placed (switched off, no mobile, opted out,
 * already spoken about this round…), the link is e-mailed straight away. The
 * system decides — never the agent.
 */
export async function contactCandidate(
  orgId: string,
  offerId: string,
): Promise<{ via: "call" | "email"; callDueAt: string | null; callRefused: string | null }> {
  const [o] = await db
    .select({
      applicationId: interviewSlotOffers.applicationId,
      createdBy: interviewSlotOffers.createdBy,
      agentRunId: interviewSlotOffers.agentRunId,
    })
    .from(interviewSlotOffers)
    .where(and(eq(interviewSlotOffers.id, offerId), eq(interviewSlotOffers.orgId, orgId)))
    .limit(1);
  if (!o) return { via: "email", callDueAt: null, callRefused: "offer not found" };
  let call: { callId: string; dueAt: Date } | null = null;
  let callRefused: string | null = null;
  try {
    const { requestSchedulingCall } = await import("../server/voice/scheduling-request.server");
    const r = await requestSchedulingCall({
      orgId,
      applicationId: o.applicationId,
      requestedBy: o.createdBy,
      requestedRunId: o.agentRunId,
      actor: o.agentRunId ? `agent:interview:${o.agentRunId}` : `user:${o.createdBy ?? "?"}`,
      now: Date.now(),
      callFirst: true,
    });
    call = { callId: r.callId, dueAt: r.dueAt };
  } catch (e) {
    callRefused = (e as Error).message;
  }
  if (!call) await sendOfferLink(orgId, offerId);
  return {
    via: call ? "call" : "email",
    callDueAt: call ? call.dueAt.toISOString() : null,
    callRefused,
  };
}

/**
 * E-mail the candidate the offer's private link, once. Claims the offer
 * atomically (link_emailed_at), so the call-end path and the sweep can both
 * call it safely. Only an open offer is e-mailed — a time booked or declined on
 * the call needs no link. Returns whether this call sent it.
 */
export async function sendOfferLink(orgId: string, offerId: string): Promise<boolean> {
  const [o] = await db
    .update(interviewSlotOffers)
    .set({ linkEmailedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(interviewSlotOffers.id, offerId),
        eq(interviewSlotOffers.orgId, orgId),
        eq(interviewSlotOffers.status, "offered"),
        sql`${interviewSlotOffers.linkEmailedAt} is null`,
        sql`${interviewSlotOffers.expiresAt} > now()`,
      ),
    )
    .returning();
  if (!o) return false;
  const [app] = await db
    .select({
      candidateName: candidates.fullName,
      candidateEmail: candidates.email,
      jobTitle: requisitions.title,
      orgName: organizations.name,
    })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(requisitions, eq(requisitions.id, applications.requisitionId))
    .innerJoin(organizations, eq(organizations.id, applications.orgId))
    .where(and(eq(applications.id, o.applicationId), eq(applications.orgId, orgId)))
    .limit(1);
  if (!app?.candidateEmail) return false;
  const { enqueueEmail, formatInOrgTZ, getOrgEmailSettings } =
    await import("./email-outbox.server");
  const tz = (await getOrgEmailSettings(orgId)).timezone;
  // A booked time of this round that was cancelled before it came (e.g. the
  // interviewer could not make it): the candidate is told it no longer stands.
  const [dropped] = await db
    .select({ at: interviews.scheduledAt })
    .from(interviews)
    .where(
      and(
        eq(interviews.orgId, orgId),
        eq(interviews.applicationId, o.applicationId),
        eq(interviews.level, o.level),
        eq(interviews.status, "cancelled"),
        sql`${interviews.scheduledAt} > now()`,
      ),
    )
    .orderBy(desc(interviews.scheduledAt))
    .limit(1);
  await enqueueEmail({
    orgId,
    kind: "interview_slots",
    templateName: "interview_slots",
    toEmail: app.candidateEmail,
    applicationId: o.applicationId,
    idempotencyKey: `interview-slots:${o.id}`,
    templateData: {
      candidateName: app.candidateName,
      orgName: app.orgName,
      jobTitle: app.jobTitle,
      roundLabel: `L${o.level} interview`,
      durationMins: String(o.durationMins),
      modeLabel: o.mode === "online" ? "Online" : o.mode === "onsite" ? "Onsite" : "Phone",
      slotsText: o.slots.map((d) => formatInOrgTZ(new Date(d), tz)).join("\n"),
      chooseUrl: `${site()}/schedule/${o.token}`,
      expiresText: formatInOrgTZ(o.expiresAt, tz),
      ...(dropped?.at ? { replacesText: formatInOrgTZ(dropped.at, tz) } : {}),
    },
  });
  return true;
}

/** Scheduling-call states during which the e-mailed link stays held. */
const CALL_LIVE = ["requested", "approved", "dialling", "in_progress", "callback"];
/** The link goes out by e-mail at the latest this long before it would close. */
export const LINK_HOLD_BEFORE_EXPIRY_MS = 12 * 3600_000;
/** …and never held longer than this after the offer, whatever the call is doing. */
export const LINK_HOLD_MAX_MS = 6 * 3600_000;

/**
 * Release held links (run by the agent tick): the scheduling call that went first
 * ended without a booking, never got going, or is taking too long — the
 * candidate then has the e-mail. Returns how many were sent.
 */
export async function releaseHeldOfferLinks(orgId?: string, now = Date.now()): Promise<number> {
  const at = new Date(now).toISOString();
  const rows = (await db.execute(sql`
    select o.id, o.org_id from interview_slot_offers o
    where o.status = 'offered' and o.link_emailed_at is null
      -- Never before the panel has agreed the times.
      and not exists (
        select 1 from interview_confirmations k
        where k.offer_id = o.id and k.state in ('pending','declined'))
      and o.expires_at > ${at}::timestamptz
      ${orgId ? sql`and o.org_id = ${orgId}` : sql``}
      and (
        o.created_at <= ${at}::timestamptz - make_interval(secs => ${LINK_HOLD_MAX_MS / 1000})
        or o.expires_at <= ${at}::timestamptz + make_interval(secs => ${LINK_HOLD_BEFORE_EXPIRY_MS / 1000})
        or not exists (
          select 1 from screening_calls c
          where c.slot_offer_id = o.id and c.status in (${sql.join(
            CALL_LIVE.map((x) => sql`${x}`),
            sql`, `,
          )})))
    limit 200`)) as unknown as { id: string; org_id: string }[];
  let sent = 0;
  for (const r of rows) if (await sendOfferLink(r.org_id, r.id)) sent++;
  return sent;
}

/** A scheduling call ended: if it left the offer open, e-mail the link now. */
export async function releaseOfferLinkAfterCall(
  orgId: string,
  offerId: string | null,
  callStatus: string,
): Promise<void> {
  if (!offerId || CALL_LIVE.includes(callStatus)) return;
  await sendOfferLink(orgId, offerId);
}

/**
 * Times may be offered only for the round the candidate is in — the one a
 * person moved them into (stage L1/L2/L3), or round 1 from the shortlist —
 * never a later round before the earlier one is done (pure; unit-tested).
 * Returns why not, or null.
 */
export function roundNotYet(stage: string, level: number): string | null {
  const m = stage.match(/^l([123])$/);
  const current = m ? Number(m[1]) : stage === "shortlisted" ? 1 : null;
  if (current === null)
    return `Interview times cannot be offered while the candidate is ${stage.replace(/_/g, " ")}.`;
  if (level > current)
    return `The candidate is in round ${current}; times for round ${level} can be offered only once a person moves them on to it, after round ${current} is done.`;
  return null;
}

/** Withdraw the not-yet-sent "pick a time" e-mails of these offers (their links no longer work). */
/**
 * One source of truth per round: when a round is booked or moved any other
 * way, every still-open offer for that candidate's round is closed — its
 * e-mails withdrawn, its panel questions superseded and its waiting scheduling
 * call stopped — so a late answer to it can never reach the candidate with a
 * second time. Returns how many offers were closed.
 */
export async function closeOffersForRound(
  orgId: string,
  applicationId: string,
  level: number,
): Promise<number> {
  const closed = await db
    .update(interviewSlotOffers)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(
      and(
        eq(interviewSlotOffers.orgId, orgId),
        eq(interviewSlotOffers.applicationId, applicationId),
        eq(interviewSlotOffers.level, level),
        eq(interviewSlotOffers.status, "offered"),
      ),
    )
    .returning({ id: interviewSlotOffers.id });
  const ids = closed.map((c) => c.id);
  if (!ids.length) return 0;
  await withdrawOfferEmails(orgId, ids);
  const { interviewConfirmations, screeningCalls, emailOutbox } = await import("@db/schema");
  await db
    .update(interviewConfirmations)
    .set({ state: "superseded" })
    .where(
      and(
        eq(interviewConfirmations.orgId, orgId),
        inArray(interviewConfirmations.offerId, ids),
        inArray(interviewConfirmations.state, ["pending", "lapsed"]),
      ),
    );
  // The panel's "which of these times work?" e-mails not yet sent.
  await db
    .update(emailOutbox)
    .set({ status: "suppressed" })
    .where(
      and(
        eq(emailOutbox.orgId, orgId),
        inArray(emailOutbox.status, ["queued", "held"]),
        sql`${emailOutbox.idempotencyKey} like any (array[${sql.join(
          ids.map((id) => sql`${`panel-time-check:${id}:%`}`),
          sql`, `,
        )}])`,
      ),
    );
  await db
    .update(screeningCalls)
    .set({
      status: "cancelled",
      dueAt: null,
      endReason: "round booked another way",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(screeningCalls.orgId, orgId),
        inArray(screeningCalls.slotOfferId, ids),
        inArray(screeningCalls.status, ["requested", "approved", "callback", "no_answer"]),
      ),
    );
  return ids.length;
}

export async function withdrawOfferEmails(orgId: string, offerIds: string[]): Promise<void> {
  if (!offerIds.length) return;
  const { emailOutbox } = await import("@db/schema");
  await db
    .update(emailOutbox)
    .set({ status: "suppressed" })
    .where(
      and(
        eq(emailOutbox.orgId, orgId),
        inArray(emailOutbox.status, ["queued", "held"]),
        inArray(
          emailOutbox.idempotencyKey,
          offerIds.map((id) => `interview-slots:${id}`),
        ),
      ),
    );
}

async function byToken(token: string) {
  return offerWhere(eq(interviewSlotOffers.token, token));
}

async function byOffer(orgId: string, offerId: string) {
  return offerWhere(
    and(eq(interviewSlotOffers.id, offerId), eq(interviewSlotOffers.orgId, orgId))!,
  );
}

async function offerWhere(where: SQL) {
  const [o] = await db
    .select({
      offer: interviewSlotOffers,
      orgName: organizations.name,
      jobTitle: requisitions.title,
      requisitionId: requisitions.id,
      candidateName: candidates.fullName,
    })
    .from(interviewSlotOffers)
    .innerJoin(applications, eq(applications.id, interviewSlotOffers.applicationId))
    .innerJoin(requisitions, eq(requisitions.id, applications.requisitionId))
    .innerJoin(organizations, eq(organizations.id, interviewSlotOffers.orgId))
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .where(where)
    .limit(1);
  return o ?? null;
}

/** A person's name for candidates: the member's name, else the first part of their email. */
export function displayName(name: string | null | undefined, email: string): string {
  if (name?.trim()) return name.trim();
  const first = email.split("@")[0]!.split(/[._-]/)[0] ?? email;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

export type PublicOffer = {
  orgName: string;
  jobTitle: string;
  roundLabel: string;
  durationMins: number;
  mode: string;
  /** "the hiring team" / "a panel of N from the hiring team" — never a name. */
  withText: string;
  timeZone: string;
  status: "offered" | "booked" | "declined" | "expired" | "cancelled";
  slots: string[];
  bookedAt: string | null;
  /** The booked round has a meeting link (sent with the invite). */
  hasMeetingLink: boolean;
};

export async function publicOffer(token: string): Promise<PublicOffer | null> {
  const o = await byToken(token);
  if (!o) return null;
  const { getOrgEmailSettings } = await import("./email-outbox.server");
  const expired = o.offer.status === "offered" && o.offer.expiresAt.getTime() < Date.now();
  const pickable = o.offer.slots.filter(
    (s) => Date.parse(s) > Date.now() + SLOT_OFFER.pickLeadHours * 3600_000,
  );
  return {
    orgName: o.orgName,
    jobTitle: o.jobTitle,
    roundLabel: `L${o.offer.level} interview`,
    durationMins: o.offer.durationMins,
    mode: o.offer.mode,
    // Never who on the public page — staff are confidential.
    withText: interviewWith(1 + (o.offer.panel?.length ?? 0)),
    timeZone: (await getOrgEmailSettings(o.offer.orgId)).timezone,
    status: expired ? "expired" : (o.offer.status as PublicOffer["status"]),
    slots: o.offer.status === "offered" && !expired ? pickable : [],
    bookedAt: o.offer.status === "booked" ? (o.offer.chosenAt?.toISOString() ?? null) : null,
    hasMeetingLink: o.offer.interviewId ? await roundHasLink(o.offer.interviewId) : false,
  };
}

/** The candidate picked a time: book it (or say plainly why it cannot be booked). */
export type SlotChoice =
  { booked: true; at: string; hasMeetingLink: boolean } | { booked: false; reason: string };

/** How the candidate chose: the e-mailed link, or on an AI scheduling call. */
type Channel =
  | { by: "link" }
  | {
      by: "phone";
      callId: string;
      /** Extra times checked free when the call was asked for (≤ 3). */
      alternates: string[];
    };

/** The candidate picked a time from the e-mailed link. */
/** Refresh the round's negotiation record after a change; pass the result through. */
async function touched<T>(
  offer: { orgId: string; applicationId: string; level: number },
  result: T,
): Promise<T> {
  const { touchRound } = await import("./round-negotiation.server");
  await touchRound(offer.orgId, { applicationId: offer.applicationId, level: offer.level });
  return result;
}

export async function chooseSlot(token: string, slot: string): Promise<SlotChoice> {
  const o = await byToken(token);
  if (!o) return { booked: false, reason: "This link is not valid." };
  return touched(o.offer, await bookOfferSlot(o, slot, { by: "link" }));
}

/**
 * The candidate picked a time on an AI scheduling call
 * (docs/voice-scheduling-call-plan.md): the same checks, claim and booking as
 * the link — one booking per offer whichever comes first — plus the call's
 * pre-checked alternates.
 */
export async function chooseSlotByOffer(
  orgId: string,
  offerId: string,
  slot: string,
  call: { callId: string; alternates: string[] },
): Promise<SlotChoice> {
  const o = await byOffer(orgId, offerId);
  if (!o) return { booked: false, reason: "That interview offer was not found." };
  return touched(o.offer, await bookOfferSlot(o, slot, { by: "phone", ...call }));
}

async function bookOfferSlot(
  o: NonNullable<Awaited<ReturnType<typeof byToken>>>,
  slot: string,
  channel: Channel,
): Promise<SlotChoice> {
  const offer = o.offer;
  if (offer.status !== "offered" || offer.expiresAt.getTime() < Date.now())
    return {
      booked: false,
      reason: "This link is no longer open. The hiring team will be in touch.",
    };
  const at = new Date(slot);
  if (Number.isNaN(at.getTime()))
    return { booked: false, reason: "Please choose one of the times offered." };
  // Only times the panel was offered. A calendar that looks free is not the
  // panel's yes, so a call's "alternates" are never bookable.
  if (!offer.slots.includes(at.toISOString()))
    return { booked: false, reason: "Please choose one of the times offered." };
  if (at.getTime() < Date.now() + SLOT_OFFER.pickLeadHours * 3600_000)
    return { booked: false, reason: "That time is too soon now — please choose a later one." };
  const { isFree } = await import("./calendar-availability.server");
  let free: { free: boolean; reason: string | null } = { free: true, reason: null };
  for (const who of [offer.interviewerEmail, ...(offer.panel ?? []).map((p) => p.email)]) {
    free = await isFree(offer.orgId, who, at.toISOString(), offer.durationMins);
    if (!free.free) break;
  }
  if (!free.free)
    return {
      booked: false,
      reason: "That time has just been taken — please choose another one.",
    };
  // Claim the offer first, so a double click or a second tab cannot book twice.
  const claimed = await db
    .update(interviewSlotOffers)
    .set({ status: "booked", chosenAt: at, updatedAt: new Date() })
    .where(and(eq(interviewSlotOffers.id, offer.id), eq(interviewSlotOffers.status, "offered")))
    .returning({ id: interviewSlotOffers.id });
  if (!claimed.length) return { booked: false, reason: "This time has already been booked." };
  // Chosen (by link or on a call): its "pick a time" e-mail, if not sent yet, is withdrawn.
  await withdrawOfferEmails(offer.orgId, [offer.id]);

  try {
    let meetingLink: string | null = null;
    if (offer.mode === "online" && offer.meetingProvider) {
      try {
        const { createMeetingLinkCore } = await import("./meetings.functions");
        meetingLink = (
          await createMeetingLinkCore(offer.orgId, {
            provider: offer.meetingProvider as "zoom" | "google_meet" | "teams",
            topic: `L${offer.level} interview: ${o.jobTitle}`,
            startIso: at.toISOString(),
            durationMins: offer.durationMins,
            attendees: [offer.interviewerEmail, ...(offer.panel ?? []).map((p) => p.email)],
            agenda: offer.agenda,
          })
        ).joinUrl;
      } catch (e) {
        // The round is booked; the team adds a link — but never silently.
        meetingLink = null;
        const { log } = await import("../server/log");
        log.warn("slot_offer.meeting_link_failed", {
          org_id: offer.orgId,
          offer_id: offer.id,
          provider: offer.meetingProvider,
          error: e as Error,
        });
      }
    }
    const { scheduleInterviewCore } = await import("./interviews.functions");
    const r = await scheduleInterviewCore(
      {
        orgId: offer.orgId,
        actor:
          channel.by === "phone"
            ? "candidate (chose the time on an AI scheduling call)"
            : "candidate (chose the time)",
        // A round still booked at this level moves to the chosen time.
        moveBooked: true,
      },
      {
        applicationId: offer.applicationId,
        level: offer.level,
        interviewer: offer.interviewerName,
        interviewerEmail: offer.interviewerEmail,
        scheduledAt: at.toISOString(),
        durationMins: offer.durationMins,
        mode: offer.mode as "online" | "onsite" | "phone",
        meetingLink,
        agenda: offer.agenda,
        panel: offer.panel ?? [],
      },
    );
    await db
      .update(interviewSlotOffers)
      .set({ interviewId: r.interviewId ?? null, updatedAt: new Date() })
      .where(eq(interviewSlotOffers.id, offer.id));
    await writeAudit({
      actor: "candidate",
      orgId: offer.orgId,
      action: "interview.slot_chosen",
      entityType: "application",
      entityId: offer.applicationId,
      detail: {
        offerId: offer.id,
        at: at.toISOString(),
        interviewId: r.interviewId,
        channel: channel.by,
        ...(channel.by === "phone" ? { callId: channel.callId } : {}),
      },
    });
    await tellThread(
      offer.orgId,
      o.requisitionId,
      `${o.candidateName} chose ${await whenText(offer.orgId, at)}${channel.by === "phone" ? " on the AI scheduling call" : ""} for their L${offer.level} interview with ${offer.interviewerName ?? offer.interviewerEmail}. It is booked${meetingLink ? " with a meeting link" : ""}, and both of them have their invites.`,
      offer.applicationId,
    );
    return { booked: true, at: at.toISOString(), hasMeetingLink: Boolean(meetingLink) };
  } catch (e) {
    // Booking failed after the claim: reopen the offer so the candidate can retry.
    await db
      .update(interviewSlotOffers)
      .set({ status: "offered", chosenAt: null, updatedAt: new Date() })
      .where(eq(interviewSlotOffers.id, offer.id));
    throw e;
  }
}

/** None of the times work: record the candidate's words and tell the team. */
/** The candidate did not take an offer of times: the coordinator tries again (capped). */
async function raiseUnanswered(
  orgId: string,
  applicationId: string,
  level: number,
  why: "declined" | "expired",
  note: string | null,
): Promise<void> {
  const { emitAgentEvent } = await import("../server/agents/events");
  await emitAgentEvent({
    orgId,
    type: "interview.slots_unanswered",
    subjectType: "application",
    subjectId: applicationId,
    actorUserId: null,
    payload: { applicationId, level, why, note },
  });
}

export async function declineSlots(token: string, note: string): Promise<boolean> {
  const o = await byToken(token);
  if (!o || o.offer.status !== "offered") return false;
  return touched(o.offer, await declineOffer(o, note, "link"));
}

/** None of the times worked on an AI scheduling call: the same path as the link. */
export async function declineSlotsByOffer(
  orgId: string,
  offerId: string,
  note: string,
): Promise<boolean> {
  const o = await byOffer(orgId, offerId);
  if (!o || o.offer.status !== "offered") return false;
  return touched(o.offer, await declineOffer(o, note, "phone"));
}

async function declineOffer(
  o: NonNullable<Awaited<ReturnType<typeof byToken>>>,
  note: string,
  by: "link" | "phone",
): Promise<boolean> {
  const clean = note.replace(/\s+/g, " ").trim().slice(0, 500);
  const done = await db
    .update(interviewSlotOffers)
    .set({ status: "declined", candidateNote: clean || null, updatedAt: new Date() })
    .where(and(eq(interviewSlotOffers.id, o.offer.id), eq(interviewSlotOffers.status, "offered")))
    .returning({ id: interviewSlotOffers.id });
  if (!done.length) return false;
  await withdrawOfferEmails(o.offer.orgId, [o.offer.id]);
  await writeAudit({
    actor: "candidate",
    orgId: o.offer.orgId,
    action: "interview.slots_declined",
    entityType: "application",
    entityId: o.offer.applicationId,
    detail: { offerId: o.offer.id, channel: by },
  });
  await tellThread(
    o.offer.orgId,
    o.requisitionId,
    `${o.candidateName} said${by === "phone" ? " on the AI scheduling call that" : ""} none of the offered times for their L${o.offer.level} interview work${clean ? `: "${clean}"` : "."} The Interview coordinator offers other times; or book a time with them directly on the Interviews page.`,
    o.offer.applicationId,
  );
  await raiseUnanswered(
    o.offer.orgId,
    o.offer.applicationId,
    o.offer.level,
    "declined",
    clean || null,
  );
  return true;
}

/** Offers past their expiry close, and the team hears about it (scheduler). */
export async function expireOffers(orgId?: string): Promise<number> {
  const rows = await db
    .update(interviewSlotOffers)
    .set({ status: "expired", updatedAt: new Date() })
    .where(
      and(
        orgId ? eq(interviewSlotOffers.orgId, orgId) : undefined,
        eq(interviewSlotOffers.status, "offered"),
        lt(interviewSlotOffers.expiresAt, new Date()),
      ),
    )
    .returning({
      orgId: interviewSlotOffers.orgId,
      applicationId: interviewSlotOffers.applicationId,
      level: interviewSlotOffers.level,
    });
  for (const r of rows) {
    const [a] = await db
      .select({ requisitionId: applications.requisitionId, name: candidates.fullName })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .where(eq(applications.id, r.applicationId))
      .limit(1);
    if (a)
      await tellThread(
        r.orgId,
        a.requisitionId,
        `${a.name} did not choose a time for their L${r.level} interview before the link expired. The Interview coordinator offers new times; or call them and book it on the Interviews page.`,
        r.applicationId,
      );
    await raiseUnanswered(r.orgId, r.applicationId, r.level, "expired", null);
  }
  return rows.length;
}

async function whenText(orgId: string, at: Date) {
  const { formatInOrgTZ, getOrgEmailSettings } = await import("./email-outbox.server");
  return formatInOrgTZ(at, (await getOrgEmailSettings(orgId)).timezone);
}

async function tellThread(
  orgId: string,
  requisitionId: string,
  body: string,
  applicationId: string | null = null,
) {
  try {
    const desk = await import("../server/desk/desk.server");
    const conv = await desk.conversationForRequisition(orgId, requisitionId);
    if (conv) await desk.postMessage(conv, { role: "desk", body, applicationId });
  } catch {
    /* the thread is a courtesy; the audit trail has the record */
  }
}

async function roundHasLink(interviewId: string): Promise<boolean> {
  const { interviews } = await import("@db/schema");
  const [r] = await db
    .select({ link: interviews.teamsLink })
    .from(interviews)
    .where(eq(interviews.id, interviewId))
    .limit(1);
  return Boolean(r?.link);
}
