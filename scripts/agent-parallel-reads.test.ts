/**
 * Read-only tool calls in one model turn run together; a write the model put
 * earlier always finishes first; results reach the transcript in the model's
 * order (2026-12-04 perf RCA). Disposable local database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { eq } from "drizzle-orm";
import { z } from "zod";

import type { AgentStepResult, AgentToolCall } from "../src/lib/ai-gateway.server";

const script: AgentStepResult[] = [];
const usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };
const say = (text: string): AgentStepResult => ({
  ok: true,
  text,
  toolCalls: [],
  stopReason: "end_turn",
  usage,
});
const call = (...calls: AgentToolCall[]): AgentStepResult => ({
  ok: true,
  text: "",
  toolCalls: calls,
  stopReason: "tool_use",
  usage,
});
const seenTranscripts: unknown[][] = [];
const realGateway = await import("../src/lib/ai-gateway.server");
mock.module("../src/lib/ai-gateway.server", () => ({
  ...realGateway,
  aiAgentStep: async (opts: { messages?: unknown[] }) => {
    seenTranscripts.push(opts.messages ?? []);
    return script.shift() ?? say("(script exhausted)");
  },
}));

const { db } = await import("../src/server/db");
const { agentPolicies, agentRuns, orgMembers, organizations, users } =
  await import("../drizzle/schema");
const registry = await import("../src/server/agents/registry");
const { runAgentTick, startRun } = await import("../src/server/agents/runtime.server");

let orgId: string;
let userId: string;
const stamp = Date.now();
const log: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("local DB only");
  const [u] = await db
    .insert(users)
    .values({ email: `par-${stamp}@test.local` })
    .returning({ id: users.id });
  userId = u!.id;
  const [o] = await db
    .insert(organizations)
    .values({ name: "Par Org", slug: `par-${stamp}`, status: "active" })
    .returning({ id: organizations.id });
  orgId = o!.id;
  await db.insert(orgMembers).values({
    orgId,
    userId,
    email: `par-${stamp}@test.local`,
    status: "active",
    isOwner: true,
    joinedAt: new Date(),
  });
});

afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(users).where(eq(users.id, userId));
});

beforeEach(async () => {
  script.length = 0;
  log.length = 0;
  seenTranscripts.length = 0;
  await db.delete(agentRuns).where(eq(agentRuns.orgId, orgId));
  await db.delete(agentPolicies).where(eq(agentPolicies.orgId, orgId));
  await db
    .insert(agentPolicies)
    .values({ orgId, agentType: "requisition", enabled: true, autonomy: "act_and_notify" });
  registry.resetRegistry();
  const slowRead = (name: string, ms: number) =>
    registry.registerTool({
      name,
      description: name,
      input: z.object({}),
      risk: "read",
      run: async () => {
        log.push(`${name}:start`);
        await sleep(ms);
        log.push(`${name}:end`);
        return { name };
      },
    } as never);
  slowRead("read_a", 150);
  slowRead("read_b", 50);
  registry.registerTool({
    name: "write_x",
    description: "write",
    input: z.object({}),
    risk: "write",
    run: async () => {
      log.push("write_x:start");
      await sleep(100);
      log.push("write_x:end");
      return { ok: true };
    },
  } as never);
  registry.registerAgent({
    type: "requisition",
    name: "Par test",
    version: "0.0.0-test",
    owner: "hr_head",
    responsibility: "Test.",
    mustNever: [],
    scope: { reads: [], writes: [], external: [] },
    gates: ["general"],
    riskTier: "low",
    evals: [],
    feature: "agent_requisition",
    system: "Test agent.",
    tools: ["read_a", "read_b", "write_x"],
  } as never);
});

describe("parallel read-only tool calls", () => {
  test("reads in one turn overlap; results keep the model's order", async () => {
    await startRun({ orgId, agentType: "requisition", principalUserId: userId, goal: "x" });
    script.push(
      call({ id: "a", name: "read_a", args: {} }, { id: "b", name: "read_b", args: {} }),
      say("done"),
    );
    await runAgentTick({ orgId });
    // read_b started before read_a finished → they ran together
    expect(log.indexOf("read_b:start")).toBeLessThan(log.indexOf("read_a:end"));
    const tools = (seenTranscripts[1] ?? []).filter(
      (m) => (m as { role: string }).role === "tool",
    ) as { toolCallId: string }[];
    expect(tools.map((t) => t.toolCallId)).toEqual(["a", "b"]);
  });

  test("a write the model put first finishes before the reads start", async () => {
    await startRun({ orgId, agentType: "requisition", principalUserId: userId, goal: "x" });
    script.push(
      call(
        { id: "w", name: "write_x", args: {} },
        { id: "a", name: "read_a", args: {} },
        { id: "b", name: "read_b", args: {} },
      ),
      say("done"),
    );
    await runAgentTick({ orgId });
    expect(log.indexOf("write_x:end")).toBeGreaterThanOrEqual(0);
    expect(log.indexOf("write_x:end")).toBeLessThan(log.indexOf("read_a:start"));
    expect(log.indexOf("write_x:end")).toBeLessThan(log.indexOf("read_b:start"));
  });

  test("a read before a write finishes before the write starts", async () => {
    await startRun({ orgId, agentType: "requisition", principalUserId: userId, goal: "x" });
    script.push(
      call({ id: "a", name: "read_a", args: {} }, { id: "w", name: "write_x", args: {} }),
      say("done"),
    );
    await runAgentTick({ orgId });
    expect(log.indexOf("read_a:end")).toBeLessThan(log.indexOf("write_x:start"));
  });
});
