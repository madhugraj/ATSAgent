/**
 * Interviews from the hiring desk chat (RCA REQ-2026-003): when a round is,
 * moving it (time, lead, panel) through the same re-schedule core, and
 * recording that it did not happen.
 * Run: bun --env-file=.env.local test scripts/desk-interviews.test.ts
 */
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

const { db } = await import("../src/server/db");
const s = await import("../drizzle/schema");
const desk = await import("../src/server/desk/desk.server");

const stamp = Date.now();
let orgId: string;
let userId: string;
let appId: string;
let roundId: string;
let conv: { id: string; orgId: string; requisitionId: string };
const lead = `priya-${stamp}@team.test`;
const other = `ravi-${stamp}@team.test`;

const last = async () =>
  (
    await db
      .select({ body: s.hiringMessages.body })
      .from(s.hiringMessages)
      .where(eq(s.hiringMessages.conversationId, conv.id))
  ).at(-1)?.body;
const round = async () =>
  (await db.select().from(s.interviews).where(eq(s.interviews.id, roundId)))[0]!;

beforeAll(async () => {
  orgId = (
    await db
      .insert(s.organizations)
      .values({ name: "Desk Interviews", slug: `dki-${stamp}`, status: "active" })
      .returning({ id: s.organizations.id })
  )[0]!.id;
  userId = (
    await db
      .insert(s.users)
      .values({ email: `ta-${stamp}@team.test` })
      .returning({ id: s.users.id })
  )[0]!.id;
  await db.insert(s.orgMembers).values([
    { orgId, userId, email: `ta-${stamp}@team.test`, fullName: "Tara TA", status: "active" },
    { orgId, email: lead, fullName: "Priya Raman", status: "active" },
    { orgId, email: other, fullName: "Ravi Kumar", status: "active" },
  ] as never);
  await db.insert(s.userRoles).values({ userId, orgId, role: "recruiter" });
  const req = (
    await db
      .insert(s.requisitions)
      .values({
        orgId,
        code: `DK${stamp}`,
        title: "AI Intern",
        status: "approved",
        createdBy: userId,
      } as never)
      .returning({ id: s.requisitions.id })
  )[0]!.id;
  const cand = (
    await db
      .insert(s.candidates)
      .values({ orgId, fullName: "Sweatha Test", email: `sweatha-${stamp}@cand.test` })
      .returning({ id: s.candidates.id })
  )[0]!.id;
  appId = (
    await db
      .insert(s.applications)
      .values({ orgId, requisitionId: req, candidateId: cand, stage: "l2" as never })
      .returning({ id: s.applications.id })
  )[0]!.id;
  roundId = (
    await db
      .insert(s.interviews)
      .values({
        orgId,
        applicationId: appId,
        level: 2,
        interviewer: "Priya Raman",
        interviewerEmail: lead,
        scheduledAt: new Date(Date.now() + 2 * 86_400_000),
        durationMins: 45,
        mode: "online",
        status: "scheduled",
      } as never)
      .returning({ id: s.interviews.id })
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

describe("interviews from the hiring desk", () => {
  test("when: the booked round and who is on it", async () => {
    await desk.manageInterviewFromDesk(conv as never, userId, { action: "when", name: "Sweatha" });
    expect(await last()).toMatch(/^Sweatha Test's L2 is .* with Priya Raman\.$/);
  });

  test("move: new time and panel, through the re-schedule core, reason kept", async () => {
    const d = new Date(Date.now() + 4 * 86_400_000);
    const when = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")} 10:00`;
    await desk.manageInterviewFromDesk(conv as never, userId, {
      action: "move",
      name: "Sweatha",
      level: 2,
      when,
      panel: ["Ravi"],
      reason: "Priya asked for Ravi to join",
    });
    expect(await last()).toMatch(/^Moved Sweatha Test's L2 to .* with Priya Raman, Ravi Kumar\./);
    const r = await round();
    expect(r.status).toBe("rescheduled");
    expect(r.panel.map((p) => p.email)).toEqual([other]);
    const ev = await db
      .select({ reason: s.stageEvents.reason })
      .from(s.stageEvents)
      .where(eq(s.stageEvents.applicationId, appId));
    expect(ev.some((e) => e.reason?.includes("Priya asked for Ravi to join"))).toBe(true);
  });

  test("move: a name that matches nobody is asked about, never guessed", async () => {
    const before = (await round()).scheduledAt;
    await desk.manageInterviewFromDesk(conv as never, userId, {
      action: "move",
      name: "Sweatha",
      interviewer: "Zed Nobody",
    });
    expect(await last()).toMatch(/^I can't tell who "Zed Nobody" is/);
    expect((await round()).scheduledAt).toEqual(before);
  });

  test("not held: recorded on the round; nothing left booked to move", async () => {
    await desk.manageInterviewFromDesk(conv as never, userId, {
      action: "not_held",
      name: "Sweatha",
      outcome: "candidate_no_show",
      reason: "she did not join",
    });
    expect(await last()).toMatch(/did not go ahead\. The Interview coordinator offers new times/);
    expect((await round()).status).not.toMatch(/^(scheduled|rescheduled)$/);
    await desk.manageInterviewFromDesk(conv as never, userId, { action: "when", name: "Sweatha" });
    expect(await last()).toMatch(/has no booked interview\. To book one, tell me the time/);
  });

  test("book: with nothing booked, a time books the round afresh with that level's people", async () => {
    const d = new Date(Date.now() + 5 * 86_400_000);
    const when = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")} 11:00`;
    await desk.manageInterviewFromDesk(conv as never, userId, {
      action: "move",
      name: "Sweatha",
      when,
      reason: "the 4 Dec round did not happen",
    });
    expect(await last()).toMatch(/^Booked Sweatha Test's L2 for .* with Priya Raman, Ravi Kumar\./);
    const live = await db
      .select({ id: s.interviews.id, status: s.interviews.status })
      .from(s.interviews)
      .where(and(eq(s.interviews.applicationId, appId), eq(s.interviews.level, 2)));
    expect(live.filter((r) => r.status === "scheduled")).toHaveLength(1);
  });

  test("only TA, the HR head or the CBO", async () => {
    await db
      .delete(s.userRoles)
      .where(and(eq(s.userRoles.userId, userId), eq(s.userRoles.orgId, orgId)));
    await desk.manageInterviewFromDesk(conv as never, userId, { action: "when", name: "Sweatha" });
    expect(await last()).toBe("Only TA, the HR head or the CBO can change an interview.");
  });
});
