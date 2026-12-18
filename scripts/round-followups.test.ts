/**
 * RCA REQ-2026-003 follow-ups: who has agreed a time, who is told, and the
 * daily "decision waiting" chase (src/lib/round-followups.server.ts).
 * Run: bun --env-file=.env.local test scripts/round-followups.test.ts
 */
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, like, sql } from "drizzle-orm";

const { db } = await import("../src/server/db");
const {
  applications,
  candidates,
  emailOutbox,
  evaluations,
  interviews,
  organizations,
  requisitions,
  users,
} = await import("../drizzle/schema");
const { panelAgreed } = await import("../src/lib/interview-confirmations.server");
const { panelStanding, deciders } = await import("../src/lib/interview-reminders.server");
const { sweepDecisionsWaiting, DECISION_WAIT_HOURS } =
  await import("../src/lib/round-followups.server");

const stamp = Date.now();
const HOUR = 3600_000;
let orgId: string;
let userId: string;
let appId: string;
let roundId: string;
const creator = `rf-${stamp}@x.test`;

beforeAll(async () => {
  orgId = (
    await db
      .insert(organizations)
      .values({ name: "Round Followups", slug: `rf-${stamp}`, status: "active" })
      .returning({ id: organizations.id })
  )[0]!.id;
  userId = (await db.insert(users).values({ email: creator }).returning({ id: users.id }))[0]!.id;
  const req = (
    await db
      .insert(requisitions)
      .values({
        orgId,
        code: `RF${stamp}`,
        title: "AI Engineer",
        status: "approved",
        createdBy: userId,
      } as never)
      .returning({ id: requisitions.id })
  )[0]!.id;
  const cand = (
    await db
      .insert(candidates)
      .values({ orgId, fullName: "Waiting Person", email: `wait-${stamp}@cand.local` })
      .returning({ id: candidates.id })
  )[0]!.id;
  appId = (
    await db
      .insert(applications)
      .values({ orgId, requisitionId: req, candidateId: cand, stage: "l3" as never })
      .returning({ id: applications.id })
  )[0]!.id;
  const done = new Date(Date.now() - (DECISION_WAIT_HOURS + 30) * HOUR);
  roundId = (
    await db
      .insert(interviews)
      .values({
        orgId,
        applicationId: appId,
        level: 3,
        interviewer: "Lead",
        interviewerEmail: creator,
        scheduledAt: done,
        completedAt: done,
        status: "completed",
      } as never)
      .returning({ id: interviews.id })
  )[0]!.id;
  await db.insert(evaluations).values({
    orgId,
    applicationId: appId,
    interviewId: roundId,
    level: 3,
    recommendation: "select",
  } as never);
});

afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(users).where(eq(users.id, userId));
});

describe("who has agreed a time", () => {
  test("a round with people but no answers has not been agreed", () => {
    expect(panelAgreed([], 2)).toBe(false);
    expect(panelAgreed([])).toBe(true); // booked by hand before answers existed
    expect(panelAgreed([{ party: "panelist", state: "accepted" }], 1)).toBe(true);
    expect(panelAgreed([{ party: "panelist", state: "lapsed" }], 1)).toBe(false);
  });

  test("someone never asked is unconfirmed when others were asked", () => {
    const s = panelStanding(["a@x", "b@x"], [], [{ email: "a@x", state: "accepted" }]);
    expect(s.unconfirmed).toEqual(["b@x"]);
    expect(s.staffed).toBe(true);
    expect(panelStanding(["a@x"], [], []).unconfirmed).toEqual([]);
  });
});

describe("who is told", () => {
  test("never the round's own people; then the role's raiser", async () => {
    // The only owner-ish fallback is the raiser, who is also the lead here.
    expect(await deciders(orgId, appId, [creator])).toEqual([]);
    expect(await deciders(orgId, appId)).toEqual([creator]);
  });
});

describe("decision waiting", () => {
  test("a scored last round with nothing booked is chased once a day", async () => {
    // No HR head or owner: the chase goes to the role's raiser, once per day.
    const sent = await sweepDecisionsWaiting(orgId);
    const again = await sweepDecisionsWaiting(orgId);
    const rows = await db
      .select({ key: emailOutbox.idempotencyKey })
      .from(emailOutbox)
      .where(
        and(eq(emailOutbox.orgId, orgId), like(emailOutbox.idempotencyKey, "decision-waiting:%")),
      );
    expect(sent).toBe(1);
    expect(again).toBe(1); // enqueued again, folded by the idempotency key
    expect(rows.length).toBe(1);
  });

  test("nothing is chased once the next round is booked", async () => {
    await db.insert(interviews).values({
      orgId,
      applicationId: appId,
      level: 4,
      scheduledAt: new Date(Date.now() + 24 * HOUR),
      status: "scheduled",
    } as never);
    expect(await sweepDecisionsWaiting(orgId)).toBe(0);
  });
});

describe("round without a time", () => {
  test("a round that did not happen and has no time is chased daily, until one is booked", async () => {
    const { roundsWithoutTime, sweepRoundsWithoutTime, ROUND_UNBOOKED_HOURS } =
      await import("../src/lib/round-followups.server");
    const [r] = await db
      .select({ req: applications.requisitionId, cand: applications.candidateId })
      .from(applications)
      .where(eq(applications.id, appId));
    const cand = (
      await db
        .insert(candidates)
        .values({ orgId, fullName: "Stalled Person", email: `stall-${stamp}@cand.local` })
        .returning({ id: candidates.id })
    )[0]!.id;
    const app2 = (
      await db
        .insert(applications)
        .values({ orgId, requisitionId: r!.req, candidateId: cand, stage: "l2" as never })
        .returning({ id: applications.id })
    )[0]!.id;
    const { emitAgentEvent } = await import("../src/server/agents/events");
    await emitAgentEvent({
      orgId,
      type: "interview.missed",
      subjectType: "application",
      subjectId: app2,
      actorUserId: null,
      payload: { level: 2, outcome: "cancelled" },
    });
    // Fresh: not yet.
    expect((await roundsWithoutTime(orgId, ROUND_UNBOOKED_HOURS)).length).toBe(0);
    await db.execute(
      sql`update agent_events set created_at = now() - interval '13 hours' where subject_id = ${app2}`,
    );
    const due = await roundsWithoutTime(orgId, ROUND_UNBOOKED_HOURS);
    expect(due.map((x) => x.application_id)).toEqual([app2]);
    expect(await sweepRoundsWithoutTime(orgId)).toBe(1);
    // Booked: no longer chased.
    await db.insert(interviews).values({
      orgId,
      applicationId: app2,
      level: 2,
      scheduledAt: new Date(Date.now() + 24 * HOUR),
      status: "scheduled",
    } as never);
    expect((await roundsWithoutTime(orgId, ROUND_UNBOOKED_HOURS)).length).toBe(0);
  });
});
