/**
 * Round negotiations N2 (docs/round-negotiation-plan.md): nothing sits
 * overdue. Each agent tick walks the open rounds whose next step is past its
 * deadline and climbs one rung of a ladder:
 *
 *  1. at the deadline — the step's own owner acts again: the Interview
 *     coordinator is asked for times (seeking), the candidate is phoned when
 *     they were only e-mailed (panel agreed), or the hiring desk is told;
 *  2. ESCALATE_AFTER_HOURS later, or once the round's target has passed —
 *     the round's owner (who decides) is e-mailed and the desk thread told,
 *     with the exact line that books it from the chat;
 *  3. then the owner again every REPEAT_HOURS until the step moves.
 *
 * The ladder resets whenever the step changes (refreshNegotiation). Every rung
 * is idempotent per round, step and rung.
 */
import { and, eq, isNull, lt, sql } from "drizzle-orm";

import { roundNegotiations } from "../../drizzle/schema";
import { db } from "../server/db";

const HOUR = 3600_000;
export const ESCALATE_AFTER_HOURS = 2;
export const REPEAT_HOURS = 24;

type Rec = typeof roundNegotiations.$inferSelect;

export type Nudge =
  | { rung: 1; act: "ask_coordinator" | "call_candidate" | "tell_desk" | "tell_owner" }
  | { rung: 2 | 3; act: "tell_owner" };

/** Pure: the rung due now for an open record, or null. */
export function nudgeDue(
  r: Pick<
    Rec,
    "status" | "nextStepDue" | "targetBy" | "nudges" | "nudgedAt" | "closedAt" | "candidate"
  >,
  now: number,
): Nudge | null {
  if (r.closedAt || !r.nextStepDue || r.nextStepDue.getTime() > now) return null;
  if (r.nudges === 0) {
    if (r.status === "seeking") return { rung: 1, act: "ask_coordinator" };
    if (r.status === "handed_off") return { rung: 1, act: "tell_owner" };
    if (r.status === "panel_agreed" && r.candidate?.via !== "call")
      return { rung: 1, act: "call_candidate" };
    return { rung: 1, act: "tell_desk" };
  }
  const last = r.nudgedAt?.getTime() ?? 0;
  if (r.nudges === 1) {
    // Rung 1 always gets its full window to work: escalating in the same tick
    // (because the round is past its target) emailed people while the
    // coordinator was already offering times.
    return now - last >= ESCALATE_AFTER_HOURS * HOUR ? { rung: 2, act: "tell_owner" } : null;
  }
  return now - last >= REPEAT_HOURS * HOUR ? { rung: 3, act: "tell_owner" } : null;
}

const STEP_SAID: Record<string, string> = {
  "coordinator offers times": "no times have been offered",
  "panel answers the offered times": "the panel has not answered the offered times",
  "candidate picks a time": "the candidate has not picked a time",
  "panel accepts the booked time": "the panel has not accepted the booked time",
  "candidate confirms the booked time": "the candidate has not confirmed the booked time",
  "a person books the time": "the coordinator stopped and nobody has booked it",
};

/** Act on every overdue round (one rung each). Returns rungs taken. */
export async function driveNegotiations(orgId?: string, now = Date.now()): Promise<number> {
  const rows = await db
    .select()
    .from(roundNegotiations)
    .where(
      and(
        isNull(roundNegotiations.closedAt),
        lt(roundNegotiations.nextStepDue, new Date(now)),
        orgId ? eq(roundNegotiations.orgId, orgId) : sql`true`,
      ),
    )
    .limit(200);
  let n = 0;
  for (const r of rows) {
    const due = nudgeDue(r, now);
    if (!due) continue;
    // Claim the rung first so two ticks never act twice.
    const claimed = await db
      .update(roundNegotiations)
      .set({ nudges: r.nudges + 1, nudgedAt: new Date(now) })
      .where(and(eq(roundNegotiations.id, r.id), eq(roundNegotiations.nudges, r.nudges)))
      .returning({ id: roundNegotiations.id });
    if (!claimed.length) continue;
    try {
      await act(r, due, now);
      n++;
    } catch {
      /* the next rung still comes; one round never stops the sweep */
    }
  }
  return n;
}

async function act(r: Rec, due: Nudge, now: number) {
  const said = STEP_SAID[r.nextStep ?? ""] ?? "it has not moved";
  const { tellDesk } = await import("./interview-confirmations.server");
  const appendHistory = (note: string) =>
    db
      .update(roundNegotiations)
      .set({
        history: sql`${roundNegotiations.history} || ${JSON.stringify([
          { at: new Date(now).toISOString(), status: r.status, commitment: r.commitment, note },
        ])}::jsonb`,
      })
      .where(eq(roundNegotiations.id, r.id));

  if (due.act === "ask_coordinator") {
    const { emitAgentEvent } = await import("../server/agents/events");
    await emitAgentEvent({
      orgId: r.orgId,
      type: "interview.time_needed",
      subjectType: "application",
      subjectId: r.applicationId,
      actorUserId: null,
      payload: { level: r.level, since: r.openedAt.toISOString() },
    });
    await appendHistory("Overdue: the Interview coordinator was asked to offer times.");
    return;
  }
  if (due.act === "call_candidate") {
    try {
      const { requestSchedulingCall } = await import("../server/voice/scheduling-request.server");
      await requestSchedulingCall({
        orgId: r.orgId,
        applicationId: r.applicationId,
        requestedBy: null,
        requestedRunId: null,
        actor: "negotiation:overdue",
        now,
      });
      await appendHistory("Overdue: the candidate is phoned about the offered times.");
      return;
    } catch (e) {
      // No phone, opted out, outside hours…: the desk hears instead.
      await appendHistory(`Overdue: could not phone the candidate (${(e as Error).message}).`);
    }
  }
  if (due.act === "tell_desk" || due.act === "call_candidate") {
    await tellDesk(
      r.orgId,
      r.applicationId,
      (cand) =>
        `${cand}'s L${r.level} interview is overdue: ${said}. I will raise it with the decider if it does not move.`,
    );
    await appendHistory(`Overdue: the hiring desk was told (${said}).`);
    return;
  }
  // tell_owner: the decider by e-mail and the desk thread, with the chat line.
  const { enqueueEmail } = await import("./email-outbox.server");
  const { deciders } = await import("./interview-reminders.server");
  const { env } = await import("../server/env");
  const [c] = (await db.execute(sql`
    select c.full_name, r.title, r.code from applications a
      join candidates c on c.id = a.candidate_id
      join requisitions r on r.id = a.requisition_id
     where a.id = ${r.applicationId}`)) as unknown as {
    full_name: string | null;
    title: string | null;
    code: string | null;
  }[];
  const cand = c?.full_name ?? "The candidate";
  const line = `book ${cand}'s L${r.level} on <day> <time> with <panelist>`;
  const to = new Set(await deciders(r.orgId, r.applicationId));
  if (r.ownerEmail) to.add(r.ownerEmail);
  const site = env.PUBLIC_SITE_URL.replace(/\/$/, "");
  for (const email of to) {
    await enqueueEmail({
      orgId: r.orgId,
      kind: "member_reminder",
      templateName: "member_reminder",
      toEmail: email,
      applicationId: r.applicationId,
      idempotencyKey: `negotiation-overdue:${r.id}:${r.nextStep}:${r.nudges + 1}:${email}`,
      templateData: {
        heading: `${cand}'s L${r.level} interview is stuck`,
        message: `${cand}'s L${r.level} interview for ${c?.code ?? ""} ${c?.title ?? "the role"} is overdue: ${said}. Book it from the hiring desk ("${line}") or on Interviews.`,
        actionUrl: `${site}/desk`,
      },
    });
  }
  await tellDesk(
    r.orgId,
    r.applicationId,
    (name) =>
      `${name}'s L${r.level} interview is still overdue: ${said}. I have told ${[...to].join(", ") || "the team"}. Book it here: "${line.replace(cand, name)}".`,
  );
  await appendHistory(`Overdue (rung ${due.rung}): ${[...to].join(", ") || "nobody"} told.`);
}
