/**
 * Follow-ups nothing else owned (RCA REQ-2026-003, December 2026). Run by the
 * agent tick; each e-mail is idempotent per round and day.
 *
 * - Decision waiting: a candidate's latest round is completed with a
 *   scorecard, they are still at that round's stage, nothing further is booked
 *   or waiting to be booked, and DECISION_WAIT_HOURS have passed — the people
 *   who decide are asked each day to move them on or close it.
 * - Candidate has not confirmed: a booked round starts within
 *   UNCONFIRMED_ALERT_HOURS and the candidate's confirmation is still pending —
 *   the team is told before the panel waits in an empty call.
 *
 * - Round without a time: a round did not happen, or the coordinator stopped
 *   offering times, ROUND_UNBOOKED_HOURS ago and nothing is booked or on offer
 *   for that round — the people who decide are told each day until it is.
 *
 * Recipients are `deciders` (HR heads, else owners; never the round's own
 * people; else the role's raiser and hiring manager).
 */
import { sql } from "drizzle-orm";

import { db } from "../server/db";

/** Hours after the latest round's scorecard before a decision is chased. */
export const DECISION_WAIT_HOURS = 24;
/** Hours before a round when an unconfirmed candidate is raised. */
export const UNCONFIRMED_ALERT_HOURS = 3;

/** Hours a round may sit with no time booked or on offer before it is chased. */
export const ROUND_UNBOOKED_HOURS = 12;

const HOUR = 3600_000;

/**
 * Rounds left without a time (shared with the health rule): the latest
 * interview.missed / interview.time_unagreed for an application and level is
 * older than `hours`, the candidate is still at that round's stage in an open
 * role, and nothing for that level is booked, waiting to be booked or on offer.
 */
export async function roundsWithoutTime(orgId: string | null, hours: number, now = Date.now()) {
  return (await db.execute(sql`
    select a.id application_id, a.org_id, x.level, x.since, c.full_name, r.title, r.code
      from (
        select e.org_id, e.subject_id::uuid application_id, (e.payload->>'level')::int level,
               max(e.created_at) since
          from agent_events e
         where e.type in ('interview.missed', 'interview.time_unagreed')
           and e.subject_type = 'application'
           and e.created_at > ${new Date(now - 14 * 24 * HOUR).toISOString()}::timestamptz
           and (${orgId}::uuid is null or e.org_id = ${orgId}::uuid)
         group by 1, 2, 3
      ) x
      join applications a on a.id = x.application_id and a.org_id = x.org_id
      join requisitions r on r.id = a.requisition_id and r.org_id = a.org_id
      join candidates c on c.id = a.candidate_id
     where x.since < ${new Date(now - hours * HOUR).toISOString()}::timestamptz
       and r.status in ('approved', 'on_hold')
       and a.stage::text = 'l' || x.level::text
       and not exists (
         select 1 from interviews n
          where n.application_id = a.id and n.org_id = a.org_id and n.level = x.level
            and (n.status in ('pending_scheduling', 'scheduled', 'rescheduled')
                 or (n.status = 'completed' and n.completed_at > x.since)))
       and not exists (
         select 1 from interview_slot_offers o
          where o.application_id = a.id and o.org_id = a.org_id and o.level = x.level
            and o.status = 'offered' and o.expires_at > now())
     limit 100`)) as unknown as {
    application_id: string;
    org_id: string;
    level: number;
    since: string;
    full_name: string | null;
    title: string | null;
    code: string | null;
  }[];
}

export async function sweepRoundsWithoutTime(orgId?: string, now = Date.now()): Promise<number> {
  const rows = await roundsWithoutTime(orgId ?? null, ROUND_UNBOOKED_HOURS, now);
  if (!rows.length) return 0;
  const { enqueueEmail } = await import("./email-outbox.server");
  const { deciders } = await import("./interview-reminders.server");
  const { env } = await import("../server/env");
  const site = env.PUBLIC_SITE_URL.replace(/\/$/, "");
  const day = new Date(now).toISOString().slice(0, 10);
  let sent = 0;
  for (const r of rows) {
    try {
      const cand = r.full_name ?? "The candidate";
      for (const to of await deciders(r.org_id, r.application_id)) {
        await enqueueEmail({
          orgId: r.org_id,
          kind: "member_reminder",
          templateName: "member_reminder",
          toEmail: to,
          applicationId: r.application_id,
          idempotencyKey: `round-unbooked:${r.application_id}:${r.level}:${to}:${day}`,
          templateData: {
            heading: `${cand}'s L${r.level} interview has no time`,
            message: `${cand}'s L${r.level} interview for ${r.code ?? ""} ${r.title ?? "the role"} has had no agreed time for over ${ROUND_UNBOOKED_HOURS} hours. Book it from the hiring desk (e.g. "book ${cand}'s L${r.level} on Friday 3 pm with <panelist>") or on Interviews.`,
            actionUrl: `${site}/desk`,
          },
        });
        sent++;
      }
    } catch {
      /* one candidate never stops the sweep */
    }
  }
  return sent;
}

export async function sweepDecisionsWaiting(orgId?: string, now = Date.now()): Promise<number> {
  const rows = (await db.execute(sql`
    select a.id application_id, a.org_id, a.stage, i.id interview_id, i.level,
           i.completed_at, c.full_name, r.title, r.code
      from applications a
      join requisitions r on r.id = a.requisition_id and r.org_id = a.org_id
      join candidates c on c.id = a.candidate_id
      join lateral (
        select x.* from interviews x
         where x.application_id = a.id and x.org_id = a.org_id and x.status = 'completed'
         order by x.level desc, x.completed_at desc nulls last limit 1
      ) i on true
     where (${orgId ?? null}::uuid is null or a.org_id = ${orgId ?? null}::uuid)
       and r.status in ('approved', 'on_hold')
       and a.stage::text = 'l' || i.level::text
       and exists (select 1 from evaluations e where e.interview_id = i.id)
       and coalesce(i.completed_at, i.scheduled_at)
           < ${new Date(now - DECISION_WAIT_HOURS * HOUR).toISOString()}::timestamptz
       and not exists (
         select 1 from interviews n
          where n.application_id = a.id and n.org_id = a.org_id
            and n.status in ('pending_scheduling', 'scheduled', 'rescheduled'))
     limit 100`)) as unknown as {
    application_id: string;
    org_id: string;
    stage: string;
    interview_id: string;
    level: number;
    completed_at: string | null;
    full_name: string | null;
    title: string | null;
    code: string | null;
  }[];
  if (!rows.length) return 0;
  const { enqueueEmail } = await import("./email-outbox.server");
  const { deciders } = await import("./interview-reminders.server");
  const { env } = await import("../server/env");
  const site = env.PUBLIC_SITE_URL.replace(/\/$/, "");
  let sent = 0;
  for (const r of rows) {
    try {
      const since = r.completed_at ? new Date(r.completed_at).getTime() : now;
      const days = Math.max(1, Math.floor((now - since) / (24 * HOUR)));
      const cand = r.full_name ?? "The candidate";
      for (const to of await deciders(r.org_id, r.application_id)) {
        await enqueueEmail({
          orgId: r.org_id,
          kind: "member_reminder",
          templateName: "member_reminder",
          toEmail: to,
          applicationId: r.application_id,
          idempotencyKey: `decision-waiting:${r.interview_id}:${to}:d${days}`,
          templateData: {
            heading: `${cand} is waiting on a decision`,
            message: `${cand}'s L${r.level} round for ${r.code ?? ""} ${r.title ?? "the role"} was completed and scored ${days} day${days === 1 ? "" : "s"} ago, and nothing further is booked. Move them to the next round or an offer, or close it.`,
            actionUrl: `${site}/interviews`,
          },
        });
        sent++;
      }
    } catch {
      /* one candidate never stops the sweep */
    }
  }
  return sent;
}

export async function sweepUnconfirmedCandidates(
  orgId?: string,
  now = Date.now(),
): Promise<number> {
  const rows = (await db.execute(sql`
    select i.id, i.org_id, i.application_id, i.level, i.scheduled_at, i.interviewer_email,
           c.full_name, r.title
      from interviews i
      join applications a on a.id = i.application_id and a.org_id = i.org_id
      join candidates c on c.id = a.candidate_id
      join requisitions r on r.id = a.requisition_id
     where (${orgId ?? null}::uuid is null or i.org_id = ${orgId ?? null}::uuid)
       and i.status in ('scheduled', 'rescheduled')
       and i.scheduled_at between ${new Date(now).toISOString()}::timestamptz
           and ${new Date(now + UNCONFIRMED_ALERT_HOURS * HOUR).toISOString()}::timestamptz
       and exists (
         select 1 from interview_confirmations k
          where k.interview_id = i.id and k.party = 'candidate' and k.state = 'pending'
            and k.scheduled_at = i.scheduled_at)
       and not exists (
         select 1 from interview_confirmations k
          where k.interview_id = i.id and k.party = 'candidate' and k.state = 'accepted'
            and k.scheduled_at = i.scheduled_at)
     limit 100`)) as unknown as {
    id: string;
    org_id: string;
    application_id: string;
    level: number;
    scheduled_at: string;
    interviewer_email: string | null;
    full_name: string | null;
    title: string | null;
  }[];
  if (!rows.length) return 0;
  const { enqueueEmail, formatInOrgTZ, getOrgEmailSettings } =
    await import("./email-outbox.server");
  const { deciders } = await import("./interview-reminders.server");
  const { env } = await import("../server/env");
  const site = env.PUBLIC_SITE_URL.replace(/\/$/, "");
  let sent = 0;
  for (const r of rows) {
    try {
      const at = new Date(r.scheduled_at);
      const when = formatInOrgTZ(at, (await getOrgEmailSettings(r.org_id)).timezone);
      const cand = r.full_name ?? "The candidate";
      // The lead hears too: they are the one who would wait in the call.
      const to = new Set(await deciders(r.org_id, r.application_id));
      if (r.interviewer_email) to.add(r.interviewer_email.trim().toLowerCase());
      for (const email of to) {
        await enqueueEmail({
          orgId: r.org_id,
          kind: "member_reminder",
          templateName: "member_reminder",
          toEmail: email,
          applicationId: r.application_id,
          idempotencyKey: `candidate-unconfirmed:${r.id}:${at.toISOString()}:${email}`,
          templateData: {
            heading: `${cand} has not confirmed today's L${r.level} interview`,
            message: `${cand}'s L${r.level} interview for ${r.title ?? "the role"} is at ${when}, and ${cand} has not confirmed this time. Reach them before the panel joins, or move the round.`,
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
