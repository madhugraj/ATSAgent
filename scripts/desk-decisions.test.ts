/**
 * Hiring decisions from the hiring desk chat (RCA REQ-2026-003): only the
 * people who decide; select hands the candidate to the Offer step, next round
 * moves them on, hold and reject need a reason; never while a round is booked.
 * Run: bun --env-file=.env.local test scripts/desk-decisions.test.ts
 */
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { asc, and, eq } from "drizzle-orm";

const { db } = await import("../src/server/db");
const s = await import("../drizzle/schema");
const desk = await import("../src/server/desk/desk.server");

const stamp = Date.now();
let orgId: string;
let userId: string;
let req: string;
let conv: { id: string };

const last = async () =>
  (
    await db
      .select({ body: s.hiringMessages.body })
      .from(s.hiringMessages)
      .where(eq(s.hiringMessages.conversationId, conv.id))
      // Without an order Postgres may return rows in any order.
      .orderBy(asc(s.hiringMessages.createdAt), asc(s.hiringMessages.id))
  ).at(-1)?.body;
const stageOf = async (id: string) =>
  (
    await db
      .select({ st: s.applications.stage })
      .from(s.applications)
      .where(eq(s.applications.id, id))
  )[0]!.st;

async function candidate(name: string, stage: string, completedLevel: number) {
  const cand = (
    await db
      .insert(s.candidates)
      .values({ orgId, fullName: name, email: `${name.split(" ")[0]}-${stamp}@cand.test` })
      .returning({ id: s.candidates.id })
  )[0]!.id;
  const app = (
    await db
      .insert(s.applications)
      .values({ orgId, requisitionId: req, candidateId: cand, stage: stage as never })
      .returning({ id: s.applications.id })
  )[0]!.id;
  const done = new Date(Date.now() - 3 * 86_400_000);
  await db.insert(s.interviews).values({
    orgId,
    applicationId: app,
    level: completedLevel,
    scheduledAt: done,
    completedAt: done,
    status: "completed",
  } as never);
  return app;
}

beforeAll(async () => {
  orgId = (
    await db
      .insert(s.organizations)
      .values({ name: "Desk Decisions", slug: `dkd-${stamp}`, status: "active" })
      .returning({ id: s.organizations.id })
  )[0]!.id;
  userId = (
    await db
      .insert(s.users)
      .values({ email: `hr-${stamp}@team.test` })
      .returning({ id: s.users.id })
  )[0]!.id;
  await db.insert(s.orgMembers).values({
    orgId,
    userId,
    email: `hr-${stamp}@team.test`,
    fullName: "Hema HR",
    status: "active",
  } as never);
  await db.insert(s.userRoles).values({ userId, orgId, role: "recruiter" });
  req = (
    await db
      .insert(s.requisitions)
      .values({
        orgId,
        code: `DD${stamp}`,
        title: "AI Intern",
        status: "approved",
        createdBy: userId,
      } as never)
      .returning({ id: s.requisitions.id })
  )[0]!.id;
  conv = (
    await db
      .insert(s.hiringConversations)
      .values({ orgId, requisitionId: req, createdBy: userId, title: "AI Intern" } as never)
      .returning()
  )[0] as never;
});

afterAll(async () => {
  await db.delete(s.organizations).where(eq(s.organizations.id, orgId));
  await db.delete(s.users).where(eq(s.users.id, userId));
});

describe("hiring decisions from the hiring desk", () => {
  test("TA alone cannot decide", async () => {
    await candidate("Vishal Test", "l3", 3);
    await desk.decideCandidateFromDesk(conv as never, userId, {
      outcome: "select",
      name: "Vishal",
    });
    expect(await last()).toBe(
      "Only the hiring manager, the HR head or the CBO can make a hiring decision.",
    );
    await db.insert(s.userRoles).values({ userId, orgId, role: "hr_head" });
  });

  test("select: noted and handed to the Offer step; audited", async () => {
    await desk.decideCandidateFromDesk(conv as never, userId, {
      outcome: "select",
      name: "Vishal",
      reason: "Strong L3",
    });
    expect(await last()).toBe("Done — Vishal Test is selected. The Offer step takes it from here.");
    const ev = await db
      .select({ id: s.agentEvents.id })
      .from(s.agentEvents)
      .where(and(eq(s.agentEvents.orgId, orgId), eq(s.agentEvents.type, "hiring.selected")));
    expect(ev).toHaveLength(1);
    const a = await db
      .select({ id: s.auditLog.id })
      .from(s.auditLog)
      .where(and(eq(s.auditLog.orgId, orgId), eq(s.auditLog.action, "desk.hiring_decision")));
    expect(a).toHaveLength(1);
  });

  test("reject needs a reason, then moves them with it", async () => {
    const app = await candidate("Rohan Test", "l2", 2);
    await desk.decideCandidateFromDesk(conv as never, userId, { outcome: "reject", name: "Rohan" });
    expect(await last()).toMatch(/^Why is Rohan Test not moving ahead\?/);
    expect(await stageOf(app)).toBe("l2");
    await desk.decideCandidateFromDesk(conv as never, userId, {
      outcome: "reject",
      name: "Rohan",
      reason: "System design below the bar",
    });
    expect(await stageOf(app)).toBe("rejected");
  });

  test("next round moves them on; never while a round is still booked", async () => {
    const app = await candidate("Meena Test", "l1", 1);
    const [booked] = await db
      .insert(s.interviews)
      .values({
        orgId,
        applicationId: app,
        level: 2,
        scheduledAt: new Date(Date.now() + 86_400_000),
        status: "scheduled",
      } as never)
      .returning({ id: s.interviews.id });
    await desk.decideCandidateFromDesk(conv as never, userId, {
      outcome: "next_round",
      name: "Meena",
    });
    expect(await last()).toMatch(/L2 is still booked or being arranged/);
    await db.delete(s.interviews).where(eq(s.interviews.id, booked!.id));
    await desk.decideCandidateFromDesk(conv as never, userId, {
      outcome: "next_round",
      name: "Meena",
    });
    expect(await last()).toMatch(/^Done — Meena Test moves to L2/);
    expect(await stageOf(app)).toBe("l2");
  });

  test("not in an interview round: said plainly", async () => {
    const cand = (
      await db
        .insert(s.candidates)
        .values({ orgId, fullName: "Asha Test", email: `asha-${stamp}@cand.test` })
        .returning({ id: s.candidates.id })
    )[0]!.id;
    await db
      .insert(s.applications)
      .values({ orgId, requisitionId: req, candidateId: cand, stage: "shortlisted" as never });
    await desk.decideCandidateFromDesk(conv as never, userId, { outcome: "select", name: "Asha" });
    expect(await last()).toMatch(/not in an interview round/);
  });
});
