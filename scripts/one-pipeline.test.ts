/**
 * One candidate, one live pipeline (src/lib/one-pipeline.server.ts):
 * agents skip people active in another open role, closing a role closes its
 * open applications and their waiting screening calls, and a second open
 * role with the same title and department is refused.
 * Run: bun --env-file=.env.local test scripts/one-pipeline.test.ts
 */
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

const { db } = await import("../src/server/db");
const { applications, candidates, organizations, requisitions, screeningCalls, users } =
  await import("../drizzle/schema");
const one = await import("../src/lib/one-pipeline.server");
const pipeline = await import("../src/lib/pipeline.server");

const stamp = Date.now();
let orgId: string;
let userId: string;
let interviewing: string; // open role where the candidate is at L2
let other: string; // open role an agent tries to add them to
let closing: string; // role that gets closed
let busy: string; // candidate at L2 in `interviewing`
let free: string; // candidate in no live process
let offerApp: string;
let shortlistedApp: string;
let callId: string;

const mkReq = async (title: string, status = "approved") =>
  (
    await db
      .insert(requisitions)
      .values({
        orgId,
        code: `OP${stamp}-${Math.random().toString(36).slice(2, 7)}`,
        title,
        location: "Chennai",
        status: status as never,
        createdBy: userId,
      } as never)
      .returning({ id: requisitions.id })
  )[0]!.id;
const mkCand = async (n: string) =>
  (
    await db
      .insert(candidates)
      .values({ orgId, fullName: n, email: `${n.replace(/\s/g, "")}-${stamp}@cand.local` })
      .returning({ id: candidates.id })
  )[0]!.id;
const mkApp = async (requisitionId: string, candidateId: string, stage: string) =>
  (
    await db
      .insert(applications)
      .values({ orgId, requisitionId, candidateId, stage: stage as never })
      .returning({ id: applications.id })
  )[0]!.id;

beforeAll(async () => {
  orgId = (
    await db
      .insert(organizations)
      .values({ name: "One Pipeline", slug: `onepipe-${stamp}`, status: "active" })
      .returning({ id: organizations.id })
  )[0]!.id;
  userId = (
    await db
      .insert(users)
      .values({ email: `op-${stamp}@x.test` })
      .returning({ id: users.id })
  )[0]!.id;
  interviewing = await mkReq("AI Intern");
  other = await mkReq("AI Engineer");
  closing = await mkReq("QA Engineer");
  busy = await mkCand("Busy Person");
  free = await mkCand("Free Person");
  await mkApp(interviewing, busy, "l2");
  shortlistedApp = await mkApp(closing, free, "shortlisted");
  offerApp = await mkApp(closing, await mkCand("Offer Person"), "offer_released");
  callId = (
    await db
      .insert(screeningCalls)
      .values({
        orgId,
        candidateId: free,
        applicationId: shortlistedApp,
        requisitionId: closing,
        status: "no_answer",
        dueAt: new Date(Date.now() + 3_600_000),
      } as never)
      .returning({ id: screeningCalls.id })
  )[0]!.id;
});

afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(users).where(eq(users.id, userId));
});

const actor = () => ({ orgId, userId, memberEmail: `op-${stamp}@x.test` });

describe("one live pipeline per candidate", () => {
  test("someone interviewing in an open role is active elsewhere", async () => {
    const m = await one.activeElsewhere(orgId, [busy, free], other);
    expect(m.get(busy)).toMatchObject({ title: "AI Intern", stage: "l2" });
    expect(m.has(free)).toBe(false);
    // Not "elsewhere" when asking about their own role.
    expect((await one.activeElsewhere(orgId, [busy], interviewing)).has(busy)).toBe(false);
  });

  test("an agent does not add them to another role; a person may, and is told", async () => {
    const byAgent = await pipeline.addApplicationsCore(actor(), {
      requisitionId: other,
      candidateIds: [busy, free],
      source: "agent_talent_pool",
      byAgent: true,
    });
    expect(byAgent.added).toBe(1);
    expect(byAgent.activeElsewhere?.map((b) => b.name)).toEqual(["Busy Person"]);
    const byPerson = await pipeline.addApplicationsCore(actor(), {
      requisitionId: other,
      candidateIds: [busy],
      source: "manual",
    });
    expect(byPerson.added).toBe(1);
    expect(byPerson.activeElsewhere?.[0]?.title).toBe("AI Intern");
  });

  test("closing a role keeps its open applications for later and cancels waiting calls", async () => {
    const n = await pipeline.closeApplicationsForRole(orgId, closing, "closer@x.test");
    expect(n).toBe(1);
    const [s] = await db
      .select({ stage: applications.stage, reason: applications.stageReason })
      .from(applications)
      .where(eq(applications.id, shortlistedApp));
    expect(s).toEqual({ stage: "reserve", reason: one.ROLE_CLOSED_REASON });
    const [o] = await db
      .select({ stage: applications.stage })
      .from(applications)
      .where(eq(applications.id, offerApp));
    expect(o!.stage).toBe("offer_released");
    const [c] = await db
      .select({ status: screeningCalls.status, dueAt: screeningCalls.dueAt })
      .from(screeningCalls)
      .where(eq(screeningCalls.id, callId));
    expect(c).toEqual({ status: "cancelled", dueAt: null });
    // Idempotent.
    expect(await pipeline.closeApplicationsForRole(orgId, closing, "closer@x.test")).toBe(0);
  });

  test("a second open role with the same title and department is found; a closed one is not", async () => {
    expect(await one.openRoleWithSameTitle(orgId, "  ai engineer ", null, "chennai")).toMatchObject(
      {
        status: "approved",
      },
    );
    await db.update(requisitions).set({ status: "closed" }).where(eq(requisitions.id, closing));
    expect(await one.openRoleWithSameTitle(orgId, "QA Engineer", null, "Chennai")).toBeNull();
    // The same job in another city is a different role.
    expect(await one.openRoleWithSameTitle(orgId, "AI Engineer", null, "Pune")).toBeNull();
  });
});
