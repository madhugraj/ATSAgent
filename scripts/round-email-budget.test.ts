/**
 * Mandatory per-round scheduling budget (src/lib/round-email-budget.server.ts):
 * per interview round, 1 booking email + 1 reschedule email, and at most two
 * candidate reminders (24 h and 2 h before). Over-budget mail is suppressed.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

const { db } = await import("../src/server/db");
const { applications, candidates, emailOutbox, interviews, organizations, requisitions, users } =
  await import("../drizzle/schema");
const { enqueueEmail } = await import("../src/lib/email-outbox.server");
const { budgetOf, roundBudgetReason } = await import("../src/lib/round-email-budget.server");
const { REMINDER_WINDOWS } = await import("../src/lib/interview-reminders.server");

const stamp = Date.now();
let orgId: string, userId: string, appId: string, l1: string, l2: string;
const to = `budget-${stamp}@test.local`;
const later = new Date(Date.now() + 30 * 864e5);

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  const [u] = await db
    .insert(users)
    .values({ email: `hr-${stamp}@test.local` })
    .returning({ id: users.id });
  userId = u!.id;
  const [o] = await db
    .insert(organizations)
    .values({ name: "Budget Org", slug: `budget-${stamp}`, status: "active" })
    .returning({ id: organizations.id });
  orgId = o!.id;
  const [r] = await db
    .insert(requisitions)
    .values({
      orgId,
      code: `BG-${stamp}`,
      title: "AI Intern",
      status: "approved",
      createdBy: userId,
    } as never)
    .returning({ id: requisitions.id });
  const [c] = await db
    .insert(candidates)
    .values({ orgId, fullName: "Budget Cand", email: to } as never)
    .returning({ id: candidates.id });
  const [a] = await db
    .insert(applications)
    .values({ orgId, requisitionId: r!.id, candidateId: c!.id, stage: "l1" } as never)
    .returning({ id: applications.id });
  appId = a!.id;
  const mk = async (level: number) => {
    const [i] = await db
      .insert(interviews)
      .values({
        orgId,
        applicationId: appId,
        level,
        interviewer: "HM",
        interviewerEmail: `hm-${stamp}@test.local`,
        scheduledAt: later,
      } as never)
      .returning({ id: interviews.id });
    return i!.id;
  };
  l1 = await mk(1);
  l2 = await mk(2);
});

afterAll(async () => {
  await db.delete(emailOutbox).where(eq(emailOutbox.orgId, orgId));
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(users).where(eq(users.id, userId));
});

const send = (kind: "interview_invite" | "interview_reminder", key: string) =>
  enqueueEmail({
    orgId,
    kind,
    templateName: kind,
    toEmail: to,
    applicationId: appId,
    idempotencyKey: key,
    availableAt: later,
  });
const status = async (key: string) =>
  (
    await db
      .select({ s: emailOutbox.status, e: emailOutbox.lastError })
      .from(emailOutbox)
      .where(and(eq(emailOutbox.orgId, orgId), eq(emailOutbox.idempotencyKey, key)))
  )[0];

describe("per-round email budget", () => {
  test("rules read plainly", () => {
    expect(budgetOf("interview_slots", "interview-slots:abc")?.kind).toBe("booking");
    expect(budgetOf("interview_reminder", "interview-moved:abc")?.kind).toBe("booking");
    expect(budgetOf("interview_reminder", "interview-reminder:abc:t:e:day")?.kind).toBe("reminder");
    expect(budgetOf("stage_update", "stage:abc")).toBeNull();
    expect(roundBudgetReason("booking", 1, 1)).toBeNull();
    expect(roundBudgetReason("booking", 2, 1)).toContain("L1");
    expect(roundBudgetReason("reminder", 2, 2)).toContain("24-hour and 2-hour");
    expect(REMINDER_WINDOWS.soonHours).toBe(2);
  });

  test("one booking and one reschedule per round; the third is blocked", async () => {
    await send("interview_invite", `interview-invite:${l1}:a`);
    await send("interview_invite", `interview-invite:${l1}:b`);
    await send("interview_invite", `interview-invite:${l1}:c`);
    expect((await status(`interview-invite:${l1}:a`))?.s).toBe("queued");
    expect((await status(`interview-invite:${l1}:b`))?.s).toBe("queued");
    const third = await status(`interview-invite:${l1}:c`);
    expect(third?.s).toBe("suppressed");
    expect(third?.e).toContain("budget:");
  });

  test("another round has its own budget", async () => {
    await send("interview_invite", `interview-invite:${l2}:a`);
    expect((await status(`interview-invite:${l2}:a`))?.s).toBe("queued");
  });

  test("two reminders per round, whatever the reschedules", async () => {
    await send("interview_reminder", `interview-reminder:${l2}:t1:${to}:day`);
    await send("interview_reminder", `interview-reminder:${l2}:t1:${to}:soon`);
    await send("interview_reminder", `interview-reminder:${l2}:t2:${to}:day`);
    expect((await status(`interview-reminder:${l2}:t2:${to}:day`))?.s).toBe("suppressed");
  });

  test("a time picked from the link gets no confirmation; the reschedule still goes", async () => {
    // A fresh day for the per-candidate cap.
    await db.delete(emailOutbox).where(eq(emailOutbox.orgId, orgId));
    const [i3] = await db
      .insert(interviews)
      .values({
        orgId,
        applicationId: appId,
        level: 3,
        interviewer: "HM",
        interviewerEmail: `hm-${stamp}@test.local`,
        scheduledAt: later,
      } as never)
      .returning({ id: interviews.id });
    const { interviewSlotOffers } = await import("../drizzle/schema");
    const [of] = await db
      .insert(interviewSlotOffers)
      .values({
        orgId,
        applicationId: appId,
        level: 3,
        interviewerName: "HM",
        interviewerEmail: `hm-${stamp}@test.local`,
        slots: [later.toISOString()],
        token: `t-${stamp}-${Math.random().toString(36).slice(2)}`,
        status: "offered",
        expiresAt: later,
        createdBy: userId,
      } as never)
      .returning({ id: interviewSlotOffers.id });
    await enqueueEmail({
      orgId,
      kind: "interview_slots",
      templateName: "interview_slots",
      toEmail: to,
      applicationId: appId,
      idempotencyKey: `interview-slots:${of!.id}`,
      availableAt: later,
    });
    await send("interview_invite", `interview-invite:${i3!.id}:pick`);
    const pick = await status(`interview-invite:${i3!.id}:pick`);
    expect(pick?.s).toBe("suppressed");
    expect(pick?.e).toContain("picked from the link");
    await send("interview_invite", `interview-invite:${i3!.id}:moved`);
    expect((await status(`interview-invite:${i3!.id}:moved`))?.s).toBe("queued");
    await send("interview_invite", `interview-invite:${i3!.id}:again`);
    expect((await status(`interview-invite:${i3!.id}:again`))?.s).toBe("suppressed");
  });

  test("mail before the budget shipped does not count; a new cycle restarts it", async () => {
    await db.delete(emailOutbox).where(eq(emailOutbox.orgId, orgId));
    const { BUDGET_EPOCH } = await import("../src/lib/round-email-budget.server");
    const { roundNegotiations } = await import("../drizzle/schema");
    const old = new Date(BUDGET_EPOCH.getTime() - 864e5);
    await db.insert(emailOutbox).values(
      ["x", "y", "z"].map((k) => ({
        orgId,
        applicationId: appId,
        kind: "interview_invite" as const,
        templateName: "interview_invite",
        toEmail: to,
        idempotencyKey: `interview-invite:${l1}:old-${k}-${stamp}`,
        status: "sent" as const,
        createdAt: old,
      })),
    );
    await send("interview_invite", `interview-invite:${l1}:fresh1`);
    await send("interview_invite", `interview-invite:${l1}:fresh2`);
    expect((await status(`interview-invite:${l1}:fresh2`))?.s).toBe("queued");
    await send("interview_invite", `interview-invite:${l1}:fresh3`);
    expect((await status(`interview-invite:${l1}:fresh3`))?.s).toBe("suppressed");
    // The round was cancelled and a new scheduling cycle opened.
    await db.insert(roundNegotiations).values({
      orgId,
      applicationId: appId,
      level: 1,
      openedAt: new Date(Date.now() + 1000),
    } as never);
    await new Promise((r) => setTimeout(r, 1100));
    await send("interview_invite", `interview-invite:${l1}:cycle2`);
    expect((await status(`interview-invite:${l1}:cycle2`))?.s).toBe("queued");
  });
});
