/**
 * The hiring desk thread read by candidate, against the disposable database:
 *  - a run about one application posts its result (and its failure) tagged
 *    with that candidate, and names the agent by its catalog label;
 *  - candidateOf only accepts applications of the same organisation;
 *  - a rejection card leaves out anyone who moved on since it was proposed
 *    (approval skips them anyway).
 * Run: bun --env-file=.env.local test scripts/desk-candidate-threads.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

const { db } = await import("../src/server/db");
const {
  applications,
  candidates,
  hiringConversations,
  hiringMessages,
  organizations,
  requisitions,
  users,
} = await import("../drizzle/schema");
const { onRunFinished, onTaskOpened, candidateOf } = await import("../src/server/desk/desk.server");
const { rejectionRows } = await import("../src/server/agents/rejection-view.server");

const stamp = Date.now();
let orgId: string;
let otherOrg: string;
let userId: string;
let convId: string;
let appA: string;
let appB: string;

async function app(org: string, reqId: string, n: string, stage: string) {
  const [c] = await db
    .insert(candidates)
    .values({ orgId: org, fullName: `Cand ${n}`, email: `ct-${n}-${stamp}@example.com` } as never)
    .returning({ id: candidates.id });
  return (
    await db
      .insert(applications)
      .values({ orgId: org, requisitionId: reqId, candidateId: c!.id, stage } as never)
      .returning({ id: applications.id })
  )[0]!.id;
}

beforeAll(async () => {
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(process.env.DATABASE_URL!).hostname))
    throw new Error("Refusing non-local database");
  const mkOrg = async (slug: string) =>
    (
      await db
        .insert(organizations)
        .values({ name: slug, slug: `${slug}-${stamp}`, status: "active" })
        .returning({ id: organizations.id })
    )[0]!.id;
  orgId = await mkOrg("ct");
  otherOrg = await mkOrg("ct-other");
  userId = (
    await db
      .insert(users)
      .values({ email: `ct-${stamp}@ct.test` })
      .returning({ id: users.id })
  )[0]!.id;
  const mkReq = async (org: string, code: string) =>
    (
      await db
        .insert(requisitions)
        .values({
          orgId: org,
          code,
          title: "AI Intern",
          status: "approved",
          createdBy: userId,
        } as never)
        .returning({ id: requisitions.id })
    )[0]!.id;
  const req = await mkReq(orgId, `REQ-CT-${stamp}`);
  appA = await app(orgId, req, "a", "ai_screened");
  appB = await app(orgId, req, "b", "shortlisted");
  convId = (
    await db
      .insert(hiringConversations)
      .values({ orgId, createdBy: userId, requisitionId: req, kind: "hiring" } as never)
      .returning({ id: hiringConversations.id })
  )[0]!.id;
  await app(otherOrg, await mkReq(otherOrg, `REQ-CTO-${stamp}`), "x", "ai_screened");
});

afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(organizations).where(eq(organizations.id, otherOrg));
  await db.delete(users).where(eq(users.id, userId));
});

describe("desk messages by candidate", () => {
  test("a failed run about an application is tagged with it and names the agent", async () => {
    await onRunFinished({
      conversationId: convId,
      orgId,
      agentType: "panel_l3",
      status: "failed",
      result: null,
      error: "Invalid thought signature.",
      subjectType: "application",
      subjectId: appA,
    });
    const [m] = await db
      .select()
      .from(hiringMessages)
      .where(eq(hiringMessages.conversationId, convId));
    expect(m!.applicationId).toBe(appA);
    expect(m!.body).toStartWith("The L3 panel agent stopped:");
    expect(m!.body).not.toContain("panel_l3");
  });

  test("a request from a run about an application (as a workflow adopts it) is tagged", async () => {
    await onTaskOpened(
      {
        conversationId: convId,
        orgId,
        agentType: "screening",
        subjectType: "application",
        subjectId: appB,
      },
      { id: crypto.randomUUID(), kind: "clarification", title: "A question", body: "Which time?" },
    );
    const rows = await db
      .select({ app: hiringMessages.applicationId, card: hiringMessages.card })
      .from(hiringMessages)
      .where(eq(hiringMessages.conversationId, convId));
    const task = rows.find((r) => (r.card as { type?: string } | null)?.type === "task");
    expect(task?.app).toBe(appB);
  });

  test("candidateOf ignores ids from another organisation", async () => {
    const [foreign] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.orgId, otherOrg));
    expect(await candidateOf(orgId, foreign!.id)).toBeNull();
    expect(await candidateOf(orgId, "not-a-uuid", foreign!.id, appB)).toBe(appB);
  });

  test("a rejection card leaves out candidates who moved on", async () => {
    const rows = await rejectionRows(orgId, [
      {
        id: "t1",
        kind: "gate",
        proposedAction: {
          args: {
            subject: {
              type: "rejection",
              items: [
                { applicationId: appA, reason: "below bar", expects: "ai_screened" },
                { applicationId: appB, reason: "below bar", expects: "ai_screened" },
              ],
            },
          },
        },
      },
    ]);
    expect(rows.get("t1")!.map((r) => r.applicationId)).toEqual([appA]);
  });
});
