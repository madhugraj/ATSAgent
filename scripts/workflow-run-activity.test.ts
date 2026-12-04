/**
 * The workflow journey's live feed (workflowRunActivity): the current step's
 * agent, its tool steps and its own words, oldest first; other tenants' runs
 * and finished runs never show.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

const { db } = await import("../src/server/db");
const { agentRuns, agentSteps, agentWorkflows, organizations, users, workflowRuns } =
  await import("../drizzle/schema");
const { workflowRunActivity } = await import("../src/server/desk/desk.server");

const stamp = Date.now();
let orgId = "";
let otherOrg = "";
let userId = "";
let wfId = "";
let wrId = "";
let agentRunId = "";

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing to run against a non-local database host");
  const [u] = await db
    .insert(users)
    .values({ email: `wfa-${stamp}@test.local` })
    .returning();
  userId = u!.id;
  const orgs = await db
    .insert(organizations)
    .values([
      { name: "A", slug: `wfa-a-${stamp}`, status: "active" },
      { name: "B", slug: `wfa-b-${stamp}`, status: "active" },
    ])
    .returning();
  orgId = orgs[0]!.id;
  otherOrg = orgs[1]!.id;
  const [wf] = await db
    .insert(agentWorkflows)
    .values({ name: `WFA ${stamp}`, graph: { nodes: [], edges: [] } })
    .returning();
  wfId = wf!.id;
  const [ar] = await db
    .insert(agentRuns)
    .values({
      orgId,
      agentType: "requisition",
      status: "running",
      principalUserId: userId,
      goal: "g",
    })
    .returning();
  agentRunId = ar!.id;
  await db.insert(agentSteps).values([
    {
      runId: agentRunId,
      orgId,
      seq: 1,
      kind: "model",
      status: "ok",
      output: { text: "I'll check the band first." },
    },
    { runId: agentRunId, orgId, seq: 2, kind: "tool", toolName: "read_requisition", status: "ok" },
    { runId: agentRunId, orgId, seq: 3, kind: "model", status: "ok", output: { text: "" } },
  ]);
  const [wr] = await db
    .insert(workflowRuns)
    .values({
      orgId,
      workflowId: wfId,
      version: 1,
      waitingRunId: agentRunId,
      context: { runs: [agentRunId] },
    })
    .returning();
  wrId = wr!.id;
});

afterAll(async () => {
  if (orgId) await db.delete(organizations).where(eq(organizations.id, orgId));
  if (otherOrg) await db.delete(organizations).where(eq(organizations.id, otherOrg));
  if (wfId) await db.delete(agentWorkflows).where(eq(agentWorkflows.id, wfId));
  if (userId) await db.delete(users).where(eq(users.id, userId));
});

test("shows the agent's words and steps, oldest first, then what it is doing now", async () => {
  const a = await workflowRunActivity(orgId, wrId);
  expect(a?.status).toBe("running");
  expect(a?.lines.map((l) => [Boolean(l.thought), l.state])).toEqual([
    [true, "done"],
    [false, "done"],
    [false, "working"],
  ]);
  expect(a?.lines[0]!.label).toBe("I'll check the band first.");
  expect(a?.lines.at(-1)!.label).toBe("Thinking");
});

test("another organisation never sees the run", async () => {
  expect(await workflowRunActivity(otherOrg, wrId)).toBeNull();
});

test("a finished agent leaves no live feed", async () => {
  await db.update(agentRuns).set({ status: "succeeded" }).where(eq(agentRuns.id, agentRunId));
  expect(await workflowRunActivity(orgId, wrId)).toBeNull();
});
