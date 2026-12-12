/**
 * Interviews from the hiring desk chat (RCA REQ-2026-003): when a round is,
 * moving it (time, lead, panel) through the same re-schedule core, and
 * recording that it did not happen.
 * Run: bun --env-file=.env.local test scripts/desk-interviews.test.ts
 */
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { asc, and, eq, inArray } from "drizzle-orm";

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
      // Without an order Postgres may return rows in any order.
      .orderBy(asc(s.hiringMessages.createdAt), asc(s.hiringMessages.id))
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
    expect(await last()).toMatch(
      /^Updated Sweatha Test's L2: .*, 45 minutes, with Priya Raman, Ravi Kumar/,
    );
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
    // Not booked is not the whole story: the round's live record is told.
    const said = await last();
    expect(said).toMatch(/^Sweatha Test's L2 is not booked; no times are out yet\./);
    expect(said).not.toMatch(/Booked:/);
    expect(said).toMatch(/Next: coordinator offers times \(due .+ IST/);
    expect(said).toMatch(/"book Sweatha Test's L2 on <day> <time> with <panelist>"/);
  });

  test("not booked but times are out: the reply names the times, the panel's answer and when the offer lapses", async () => {
    const at = new Date(Date.now() + 5 * 86_400_000);
    await db.insert(s.interviewSlotOffers).values({
      orgId,
      applicationId: appId,
      level: 2,
      interviewerEmail: lead,
      slots: [at.toISOString()],
      token: `tok-open-${stamp}`,
      status: "offered",
      expiresAt: new Date(Date.now() + 86_400_000),
    } as never);
    const { refreshNegotiation } = await import("../src/lib/round-negotiation.server");
    await refreshNegotiation(orgId, appId, 2);
    await desk.manageInterviewFromDesk(conv as never, userId, { action: "when", name: "Sweatha" });
    const said = await last();
    expect(said).toMatch(/^Sweatha Test's L2 is not booked/);
    expect(said).toMatch(/Times: .+ IST/);
    expect(said).toMatch(/The offer is open until .+ IST\./);
    await db
      .update(s.interviewSlotOffers)
      .set({ status: "cancelled" } as never)
      .where(eq(s.interviewSlotOffers.token, `tok-open-${stamp}`));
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
    expect(await last()).toMatch(
      /^Booked Sweatha Test's L2: .*, 45 minutes, with Priya Raman, Ravi Kumar/,
    );
    const live = await db
      .select({ id: s.interviews.id, status: s.interviews.status })
      .from(s.interviews)
      .where(and(eq(s.interviews.applicationId, appId), eq(s.interviews.level, 2)));
    expect(live.filter((r) => r.status === "scheduled")).toHaveLength(1);
  });

  const liveRound = async () =>
    (
      await db
        .select()
        .from(s.interviews)
        .where(
          and(
            eq(s.interviews.applicationId, appId),
            eq(s.interviews.level, 2),
            inArray(s.interviews.status, ["scheduled", "rescheduled"]),
          ),
        )
    )[0]!;
  const day = (n: number, hh: string) => {
    const d = new Date(Date.now() + n * 86_400_000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")} ${hh}`;
  };

  test("check: says whether the panel is free and books nothing", async () => {
    const before = await liveRound();
    await desk.manageInterviewFromDesk(conv as never, userId, {
      action: "check",
      name: "Sweatha",
      when: day(6, "16:00"),
      interviewer: "Priya",
      durationMins: 30,
    });
    expect(await last()).toMatch(/free .* for 30 minutes.*Nothing is booked yet/);
    const after = await liveRound();
    expect(after.id).toBe(before.id);
    expect(after.scheduledAt).toEqual(before.scheduledAt);
  });

  test("the same round again is not re-booked: nothing to change", async () => {
    const r = await liveRound();
    const invites = async () =>
      (
        await db
          .select({ id: s.emailOutbox.id })
          .from(s.emailOutbox)
          .where(eq(s.emailOutbox.applicationId, appId))
      ).length;
    const n = await invites();
    const d = r.scheduledAt!;
    // The booked time in the organisation's zone.
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(d)
        .map((x) => [x.type, x.value]),
    );
    const when = `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
    await desk.manageInterviewFromDesk(conv as never, userId, {
      action: "move",
      name: "Sweatha",
      when,
    });
    expect(await last()).toMatch(/^Nothing to change: /);
    expect(await invites()).toBe(n);
  });

  test("length only: '30 minutes' changes the round's length", async () => {
    await desk.manageInterviewFromDesk(conv as never, userId, {
      action: "move",
      name: "Sweatha",
      durationMins: 30,
    });
    expect(await last()).toMatch(/30 minutes/);
    expect((await liveRound()).durationMins).toBe(30);
  });

  test("booking closes every other open offer for the round: a late panel answer cannot reach the candidate", async () => {
    const [o] = await db
      .insert(s.interviewSlotOffers)
      .values({
        orgId,
        applicationId: appId,
        level: 2,
        interviewerEmail: lead,
        slots: [new Date(Date.now() + 9 * 86_400_000).toISOString()],
        token: `tok-${stamp}`,
        status: "offered",
        expiresAt: new Date(Date.now() + 86_400_000),
      } as never)
      .returning({ id: s.interviewSlotOffers.id });
    await db.insert(s.emailOutbox).values({
      orgId,
      kind: "interview_slots",
      templateName: "interview_slots",
      toEmail: `sweatha-${stamp}@cand.test`,
      applicationId: appId,
      idempotencyKey: `interview-slots:${o!.id}`,
      status: "held",
      templateData: {},
    } as never);
    await desk.manageInterviewFromDesk(conv as never, userId, {
      action: "move",
      name: "Sweatha",
      when: day(7, "15:00"),
    });
    expect(await last()).toMatch(/times offered earlier for this round were withdrawn/);
    const [after] = await db
      .select({ status: s.interviewSlotOffers.status })
      .from(s.interviewSlotOffers)
      .where(eq(s.interviewSlotOffers.id, o!.id));
    expect(after!.status).toBe("cancelled");
    const [mail] = await db
      .select({ status: s.emailOutbox.status })
      .from(s.emailOutbox)
      .where(eq(s.emailOutbox.idempotencyKey, `interview-slots:${o!.id}`));
    expect(mail!.status).toBe("suppressed");
  });

  test("only TA, the HR head or the CBO", async () => {
    await db
      .delete(s.userRoles)
      .where(and(eq(s.userRoles.userId, userId), eq(s.userRoles.orgId, orgId)));
    await desk.manageInterviewFromDesk(conv as never, userId, { action: "when", name: "Sweatha" });
    expect(await last()).toBe("Only TA, the HR head or the CBO can change an interview.");
  });
});
