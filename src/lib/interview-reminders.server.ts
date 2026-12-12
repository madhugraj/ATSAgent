/**
 * Pre-interview reminders. Run by the agent tick (every minute): for every
 * booked round (scheduled / rescheduled) the candidate and each panelist get
 *   ~24 h before → "tomorrow" reminder;
 *   ~2 h before  → "starting soon" reminder.
 * Each reminder is sent once: the outbox idempotency key carries the round's
 * start time; the per-round budget (round-email-budget.server.ts) still
 * allows only two candidate reminders per round, whatever the reschedules. A round booked inside a window
 * only gets the later reminder that still applies (no burst right after the
 * invite), and the day reminder is skipped when the round was booked less
 * than a few hours ago (the invite has just gone out).
 */
import { and, eq, inArray, sql } from "drizzle-orm";

import { db } from "../server/db";
import {
  applications,
  candidates,
  interviewConfirmations,
  interviews,
  organizations,
  requisitions,
} from "@db/schema";

export const REMINDER_WINDOWS = { dayHours: 24, soonHours: 2, freshBookingHours: 3 } as const;
const HOUR = 3600_000;

export type ReminderStep = "day" | "soon";

/**
 * Which reminder a round `hoursUntil` from now is due (pure). `null` when it
 * has started or is further out than a day. `hoursSinceBooked` suppresses the
 * day reminder right after the invite.
 */
export function reminderStep(hoursUntil: number, hoursSinceBooked = Infinity): ReminderStep | null {
  if (hoursUntil <= 0) return null;
  if (hoursUntil <= REMINDER_WINDOWS.soonHours) return "soon";
  if (hoursUntil <= REMINDER_WINDOWS.dayHours) {
    return hoursSinceBooked < REMINDER_WINDOWS.freshBookingHours ? null : "day";
  }
  return null;
}

/** Idempotency key for one reminder (start time included so a reschedule re-arms). */
export function reminderKey(
  interviewId: string,
  scheduledAt: Date,
  email: string,
  step: ReminderStep,
): string {
  return `interview-reminder:${interviewId}:${scheduledAt.toISOString()}:${email.toLowerCase()}:${step}`;
}

/**
 * The panelist's own confirmation link for this booked time, if they were asked
 * for one: the reminder links to it so they can change the time or length
 * without signing in. None is created here — a reminder never opens a new ask.
 */
async function panelistToken(
  orgId: string,
  interviewId: string,
  scheduledAt: Date,
  email: string,
): Promise<string | null> {
  const [row] = await db
    .select({ token: interviewConfirmations.token })
    .from(interviewConfirmations)
    .where(
      and(
        eq(interviewConfirmations.orgId, orgId),
        eq(interviewConfirmations.interviewId, interviewId),
        eq(interviewConfirmations.party, "panelist"),
        eq(interviewConfirmations.email, email.toLowerCase()),
        eq(interviewConfirmations.scheduledAt, scheduledAt),
        inArray(interviewConfirmations.state, ["pending", "accepted"]),
      ),
    )
    .limit(1);
  return row?.token ?? null;
}

/** Everyone on the round said they cannot make it (pure). */
export function noInterviewer(r: {
  lead: string | null;
  panel: { email: string }[] | null;
  unavailable: { email: string }[] | null;
}): boolean {
  const away = new Set((r.unavailable ?? []).map((u) => u.email.trim().toLowerCase()));
  const people = [r.lead, ...(r.panel ?? []).map((p) => p.email)]
    .map((e) => e?.trim().toLowerCase())
    .filter(Boolean) as string[];
  return people.every((e) => away.has(e));
}

/** Within this many hours of the start, an unstaffed round is moved and the candidate told. */
export const UNSTAFFED_MOVE_HOURS = 1;
/** Within this many hours, a panel that has not confirmed gets HR an urgent alert. */
export const UNCONFIRMED_URGENT_HOURS = 3;

/**
 * Who on a booked round has not said yes to its time (pure): a panelist whose
 * confirmation for this time is still pending or lapsed. Silence is never a
 * yes. A round with no confirmations at all (booked by hand before answers
 * existed) is taken as agreed; on a round where others were asked, someone with
 * no answer row was never asked, so they are not confirmed.
 */
export function panelStanding(
  people: string[],
  away: string[],
  answers: { email: string; state: string }[],
): { staffed: boolean; unconfirmed: string[]; away: string[] } {
  const gone = new Set(away.map((e) => e.trim().toLowerCase()));
  const state = new Map(answers.map((a) => [a.email.trim().toLowerCase(), a.state]));
  const here = [...new Set(people.map((e) => e.trim().toLowerCase()).filter(Boolean))].filter(
    (e) => !gone.has(e),
  );
  const asked = state.size > 0;
  const unconfirmed = here.filter((e) => {
    const s = state.get(e);
    return s === undefined ? asked : s !== "accepted";
  });
  return {
    staffed: here.some((e) => !unconfirmed.includes(e)),
    unconfirmed,
    away: [...gone],
  };
}

/**
 * Who is told about a round: HR heads (and whoever decides an open stand-in for
 * the candidate), never the round's own people — a panelist who missed it is
 * not asked to report themselves. With nobody left, the role's raiser and
 * hiring manager.
 */
export async function deciders(
  orgId: string,
  applicationId: string,
  exclude: (string | null | undefined)[] = [],
): Promise<string[]> {
  const out = new Set(exclude.map((e) => (e ?? "").trim().toLowerCase()).filter(Boolean));
  const keep = (emails: string[]) =>
    [...new Set(emails.map((e) => e.trim().toLowerCase()))].filter((e) => e && !out.has(e));
  const first = keep(await decidersAll(orgId, applicationId));
  if (first.length) return first;
  const rows = (await db.execute(sql`
    select u.email from applications a join requisitions r on r.id = a.requisition_id
      join users u on u.id = r.created_by
     where a.id = ${applicationId} and a.org_id = ${orgId}
    union
    select m.email from applications a join requisitions r on r.id = a.requisition_id
      join org_members m on m.id = r.hiring_manager_member_id
     where a.id = ${applicationId} and a.org_id = ${orgId} and m.email is not null
  `)) as unknown as { email: string }[];
  return keep(rows.map((r) => r.email));
}

/** People on a round: lead + panel e-mails. */
export async function roundPeople(orgId: string, interviewId: string): Promise<string[]> {
  const [iv] = await db
    .select({ lead: interviews.interviewerEmail, panel: interviews.panel })
    .from(interviews)
    .where(and(eq(interviews.id, interviewId), eq(interviews.orgId, orgId)))
    .limit(1);
  return [
    iv?.lead ?? "",
    ...((Array.isArray(iv?.panel) ? iv!.panel : []) as { email?: string | null }[]).map(
      (p) => p?.email ?? "",
    ),
  ].filter(Boolean);
}

async function decidersAll(orgId: string, applicationId: string): Promise<string[]> {
  const rows = (await db.execute(sql`
    select distinct u.email from agent_tasks t join users u on u.id = t.assignee_user_id
     where t.org_id = ${orgId} and t.status = 'open'
       and t.proposed_action #>> '{args,subject,type}' = 'panel_substitute'
       and t.proposed_action #>> '{args,subject,applicationId}' = ${applicationId}
    union
    select distinct u.email from user_roles ur join users u on u.id = ur.user_id
     where ur.org_id = ${orgId} and ur.role = 'hr_head'
    union
    select distinct m.email from org_members m
     where m.org_id = ${orgId} and m.is_owner and m.email is not null
       and not exists (select 1 from user_roles x where x.org_id = ${orgId} and x.role = 'hr_head')
  `)) as unknown as { email: string }[];
  return rows.map((r) => r.email);
}

/**
 * A booked round whose panel has not all said yes (or cannot come):
 * - the day before, HR is told who has not confirmed (once);
 * - within 3 hours, HR gets an urgent alert (once);
 * - when nobody on the panel has confirmed: the candidate is not reminded, and
 *   an hour before the round is called off, the candidate is told with an
 *   apology and new times are offered.
 * Returns true when no one on the panel has confirmed (no reminders for it).
 */
async function unstaffed(
  r: {
    id: string;
    orgId: string | null;
    applicationId: string;
    level: number;
    scheduledAt: Date | null;
    lead: string | null;
    panel: { email: string }[] | null;
    unavailable: { email: string }[] | null;
    candidateName: string | null;
    jobTitle: string | null;
  },
  now: number,
  site: string,
): Promise<boolean> {
  if (!r.orgId || !r.scheduledAt) return false;
  const answers = await db
    .select({ email: interviewConfirmations.email, state: interviewConfirmations.state })
    .from(interviewConfirmations)
    .where(
      and(
        eq(interviewConfirmations.orgId, r.orgId),
        eq(interviewConfirmations.interviewId, r.id),
        eq(interviewConfirmations.party, "panelist"),
        eq(interviewConfirmations.scheduledAt, r.scheduledAt),
        sql`${interviewConfirmations.state} <> 'superseded'`,
      ),
    );
  const people = [r.lead, ...(r.panel ?? []).map((p) => p.email)].filter(Boolean) as string[];
  const p = panelStanding(
    people,
    (r.unavailable ?? []).map((u) => u.email),
    answers,
  );
  if (p.staffed && !p.unconfirmed.length) return false;
  const hours = (r.scheduledAt.getTime() - now) / HOUR;
  const [app] = await db
    .select({ requisitionId: applications.requisitionId })
    .from(applications)
    .where(and(eq(applications.orgId, r.orgId), eq(applications.id, r.applicationId)))
    .limit(1);
  if (!app) return !p.staffed;
  if (!p.staffed && hours <= UNSTAFFED_MOVE_HOURS) {
    const { recordMissedRound } = await import("./interviews.functions");
    await recordMissedRound(
      r.orgId,
      { ...r, requisitionId: app.requisitionId },
      "interviewer_unavailable",
      p.unconfirmed.length
        ? "the panel did not confirm the time"
        : "no interviewer was available and no stand-in was approved in time",
      { email: "system", userId: null },
    );
    return true;
  }
  const urgent = hours <= UNCONFIRMED_URGENT_HOURS;
  const { enqueueEmail, formatInOrgTZ, getOrgEmailSettings } =
    await import("./email-outbox.server");
  const when = formatInOrgTZ(r.scheduledAt, (await getOrgEmailSettings(r.orgId)).timezone);
  const cand = r.candidateName ?? "The candidate";
  const notYet = p.unconfirmed.join(", ");
  const heading = !p.staffed
    ? `${urgent ? "Urgent: n" : "N"}o confirmed interviewer for ${r.candidateName ?? "a candidate"}'s L${r.level} interview`
    : `${urgent ? "Urgent: " : ""}${notYet} has not confirmed ${r.candidateName ?? "a candidate"}'s L${r.level} interview`;
  const message = [
    `${cand}'s L${r.level} interview for ${r.jobTitle ?? "the role"} is on ${when}.`,
    p.away.length ? `Cannot make it: ${p.away.join(", ")}.` : "",
    p.unconfirmed.length ? `Has not confirmed the time: ${notYet}.` : "",
    !p.staffed
      ? "Get a yes from the panel, approve a stand-in, or move the round. If nobody confirms, it is called off an hour before and the candidate is told."
      : "Ask them to confirm, or replace them on the round.",
  ]
    .filter(Boolean)
    .join(" ");
  for (const email of await deciders(r.orgId, r.applicationId, [
    r.lead,
    ...(r.panel ?? []).map((x) => x.email),
  ])) {
    await enqueueEmail({
      orgId: r.orgId,
      kind: "member_reminder",
      templateName: "member_reminder",
      toEmail: email,
      applicationId: r.applicationId,
      idempotencyKey: `interview-unstaffed:${r.id}:${r.scheduledAt.toISOString()}:${email}:${urgent ? "urgent" : "day"}`,
      templateData: { heading, message, actionUrl: `${site}/interviews` },
    });
  }
  return !p.staffed;
}

export async function sweepInterviewReminders(orgId?: string, now = Date.now()): Promise<number> {
  const rounds = await db
    .select({
      id: interviews.id,
      orgId: interviews.orgId,
      applicationId: interviews.applicationId,
      level: interviews.level,
      scheduledAt: interviews.scheduledAt,
      durationMins: interviews.durationMins,
      mode: interviews.mode,
      link: interviews.teamsLink,
      lead: interviews.interviewerEmail,
      leadName: interviews.interviewer,
      panel: interviews.panel,
      unavailable: interviews.unavailable,
      createdAt: interviews.createdAt,
      candidateName: candidates.fullName,
      candidateEmail: candidates.email,
      stage: applications.stage,
      jobTitle: requisitions.title,
      orgName: organizations.name,
    })
    .from(interviews)
    .innerJoin(
      applications,
      and(eq(applications.id, interviews.applicationId), eq(applications.orgId, interviews.orgId)),
    )
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(requisitions, eq(requisitions.id, applications.requisitionId))
    .innerJoin(organizations, eq(organizations.id, interviews.orgId))
    .where(
      and(
        orgId ? eq(interviews.orgId, orgId) : sql`true`,
        inArray(interviews.status, ["scheduled", "rescheduled"]),
        sql`${interviews.scheduledAt} > ${new Date(now).toISOString()}::timestamptz`,
        sql`${interviews.scheduledAt} <= ${new Date(now + REMINDER_WINDOWS.dayHours * HOUR).toISOString()}::timestamptz`,
      ),
    )
    .limit(500);

  const { enqueueEmail, formatInOrgTZ, getOrgEmailSettings } =
    await import("./email-outbox.server");
  const { interviewWith } = await import("./interview-with");
  const { env } = await import("../server/env");
  const site = env.PUBLIC_SITE_URL.replace(/\/$/, "");
  const tzByOrg = new Map<string, string>();
  let sent = 0;

  for (const r of rounds) {
    if (!r.orgId || !r.scheduledAt) continue;
    if (r.stage === "rejected" || r.stage === "withdrawn") continue;
    const step = reminderStep(
      (r.scheduledAt.getTime() - now) / HOUR,
      r.createdAt ? (now - r.createdAt.getTime()) / HOUR : Infinity,
    );
    try {
      if (await unstaffed(r, now, site)) continue;
    } catch {
      /* one round never stops the sweep */
    }
    if (!step) continue;
    try {
      let tz = tzByOrg.get(r.orgId);
      if (!tz) {
        tz = (await getOrgEmailSettings(r.orgId)).timezone;
        tzByOrg.set(r.orgId, tz);
      }
      const away = new Set((r.unavailable ?? []).map((u) => u.email.toLowerCase()));
      const panel = [
        ...(r.lead ? [{ email: r.lead, name: r.leadName }] : []),
        ...(r.panel ?? []).map((p) => ({ email: p.email, name: p.name })),
      ]
        .map((p) => ({ ...p, email: p.email.trim().toLowerCase() }))
        .filter(
          (p, i, all) =>
            p.email && !away.has(p.email) && all.findIndex((x) => x.email === p.email) === i,
        );
      const common = {
        orgName: r.orgName,
        jobTitle: r.jobTitle,
        candidateName: r.candidateName ?? undefined,
        roundLabel: `L${r.level} interview`,
        scheduledAtText: formatInOrgTZ(r.scheduledAt, tz),
        durationMins: String(r.durationMins),
        modeLabel: r.mode === "online" ? "Online" : r.mode === "onsite" ? "Onsite" : "Phone",
        whereText: r.link?.trim() || undefined,
        step,
      };

      if (r.candidateEmail) {
        await enqueueEmail({
          orgId: r.orgId,
          kind: "interview_reminder",
          templateName: "interview_reminder",
          toEmail: r.candidateEmail,
          applicationId: r.applicationId,
          idempotencyKey: reminderKey(r.id, r.scheduledAt, r.candidateEmail, step),
          templateData: {
            ...common,
            audience: "candidate",
            recipientName: r.candidateName ?? undefined,
            withText: interviewWith(panel.length),
          },
        });
        sent++;
      }
      for (const p of panel) {
        const token = await panelistToken(r.orgId, r.id, r.scheduledAt, p.email);
        await enqueueEmail({
          orgId: r.orgId,
          kind: "interviewer_reminder",
          templateName: "interview_reminder",
          toEmail: p.email,
          applicationId: r.applicationId,
          idempotencyKey: reminderKey(r.id, r.scheduledAt, p.email, step),
          templateData: {
            ...common,
            audience: "panel",
            recipientName: p.name ?? undefined,
            actionUrl: `${site}/interviews/mine`,
            ...(token ? { changeUrl: `${site}/confirm/${token}?change=1` } : {}),
          },
        });
        sent++;
      }
    } catch {
      /* one round never stops the sweep */
    }
  }
  return sent;
}

/** Minutes after a round's start before HR is asked whether it happened. */
export const STARTED_CHECK_MINUTES = 15;
/** Days a passed round with no outcome keeps being asked about. */
export const STARTED_CHECK_DAYS = 7;

/**
 * Did the round happen? Run by the agent tick: a booked round 15 minutes past
 * its planned end, with no scorecard and no transcript, gets HR one e-mail asking —
 * before the panel is only chased for a scorecard. Marking it not held on the
 * Interviews page tells the candidate (with an apology) and offers new times.
 */
export async function sweepStartedRounds(orgId?: string, now = Date.now()): Promise<number> {
  // Asked again each day for up to STARTED_CHECK_DAYS: a round nobody answers
  // for never just sits booked (a health rule flags it on the agent board).
  const from = new Date(now - STARTED_CHECK_DAYS * 24 * HOUR).toISOString();
  const to = new Date(now - STARTED_CHECK_MINUTES * 60_000).toISOString();
  const rows = (await db.execute(sql`
    select i.id, i.org_id, i.application_id, i.level, i.scheduled_at, i.interviewer,
           i.interviewer_email, c.full_name, r.title
      from interviews i
      join applications a on a.id = i.application_id and a.org_id = i.org_id
      join candidates c on c.id = a.candidate_id
      join requisitions r on r.id = a.requisition_id
     where i.status in ('scheduled', 'rescheduled')
       and (${orgId ?? null}::uuid is null or i.org_id = ${orgId ?? null}::uuid)
       -- Past the round's planned end (the transcript only comes after it ends).
       and i.scheduled_at + make_interval(mins => coalesce(i.duration_mins, 60))
           between ${from}::timestamptz and ${to}::timestamptz
       and coalesce(i.transcription, '') <> 'ready'
       and not exists (select 1 from evaluations e where e.interview_id = i.id)
     limit 100`)) as unknown as {
    id: string;
    org_id: string;
    application_id: string;
    level: number;
    scheduled_at: string;
    interviewer: string | null;
    interviewer_email: string | null;
    full_name: string | null;
    title: string | null;
  }[];
  if (!rows.length) return 0;
  const { enqueueEmail, formatInOrgTZ, getOrgEmailSettings } =
    await import("./email-outbox.server");
  const { env } = await import("../server/env");
  const site = env.PUBLIC_SITE_URL.replace(/\/$/, "");
  let sent = 0;
  for (const r of rows) {
    try {
      const when = formatInOrgTZ(
        new Date(r.scheduled_at),
        (await getOrgEmailSettings(r.org_id)).timezone,
      );
      const who = r.interviewer ?? r.interviewer_email ?? "the panel";
      const day = Math.max(0, Math.floor((now - new Date(r.scheduled_at).getTime()) / (24 * HOUR)));
      for (const email of await deciders(
        r.org_id,
        r.application_id,
        await roundPeople(r.org_id, r.id),
      )) {
        await enqueueEmail({
          orgId: r.org_id,
          kind: "member_reminder",
          templateName: "member_reminder",
          toEmail: email,
          applicationId: r.application_id,
          // One a day: day 0 keeps the original key, so nothing already sent repeats.
          idempotencyKey: `interview-started-check:${r.id}:${new Date(r.scheduled_at).toISOString()}:${email}${day ? `:d${day}` : ""}`,
          templateData: {
            heading: `Did ${r.full_name ?? "the candidate"}'s L${r.level} interview take place?`,
            message: `${r.full_name ?? "The candidate"}'s L${r.level} interview for ${r.title ?? "the role"} with ${who} was due at ${when}. ${STARTED_CHECK_MINUTES} minutes after it should have ended there is no transcript and no scorecard. If the interviewer has not joined, mark the round as not held on the Interviews page: the candidate is told at once, with an apology, and offered new times.`,
            actionUrl: `${site}/interviews`,
          },
        });
        sent++;
      }
    } catch {
      /* one round never stops the sweep */
    }
  }
  return sent;
}
