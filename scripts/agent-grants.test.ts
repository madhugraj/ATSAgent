/**
 * Per-organisation agent grants (src/server/agents/grants.server.ts, migration
 * 0109): locked agents cannot be switched on, start or run; grants come from
 * the platform, from granted workflows, or are always available (Aditi).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

import type { WorkflowGraph } from "../drizzle/schema";

const { db } = await import("../src/server/db");
const {
  agentPolicies,
  agentWorkflowGrants,
  agentWorkflows,
  agentWorkflowVersions,
  auditLog,
  organizations,
  users,
} = await import("../drizzle/schema");
const g = await import("../src/server/agents/grants.server");
const { loadPolicy } = await import("../src/server/agents/policy");

describe("agent grants", () => {
  const stamp = Date.now();
  let orgId = "";
  let sandboxId = "";
  let userId = "";
  let workflowId = "";

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
      throw new Error("Refusing to run against a non-local database host");
    const [u] = await db
      .insert(users)
      .values({ email: `grants-${stamp}@test.local` })
      .returning({ id: users.id });
    userId = u!.id;
    const orgs = await db
      .insert(organizations)
      .values([
        { name: "Tenant", slug: `grants-a-${stamp}`, status: "active" },
        { name: "Sandbox", slug: `grants-b-${stamp}`, status: "active" },
      ])
      .returning({ id: organizations.id });
    orgId = orgs[0]!.id;
    sandboxId = orgs[1]!.id;
    // The tenant switched the Offer agent on itself.
    await db.insert(agentPolicies).values([
      { orgId, agentType: "offer", enabled: true },
      { orgId: sandboxId, agentType: "offer", enabled: true },
    ]);
  });

  afterAll(async () => {
    await db.delete(organizations).where(eq(organizations.id, orgId));
    await db.delete(organizations).where(eq(organizations.id, sandboxId));
    if (workflowId) await db.delete(agentWorkflows).where(eq(agentWorkflows.id, workflowId));
    await db.delete(users).where(eq(users.id, userId));
  });

  test("an organisation with no grant rows keeps the pre-grant behaviour (sandboxes)", async () => {
    expect(await g.grantsEnforced(sandboxId)).toBe(false);
    expect(await g.agentGranted(sandboxId, "offer")).toBe(true);
    expect((await loadPolicy(sandboxId, "offer")).enabled).toBe(true);
  });

  test("once enforced, an agent the platform did not grant is locked — even if switched on", async () => {
    await g.startEnforcing(orgId);
    expect(await g.grantsEnforced(orgId)).toBe(true);
    expect(await g.agentGranted(orgId, "copilot")).toBe(true);
    expect(await g.agentGranted(orgId, "offer")).toBe(false);
    expect((await loadPolicy(orgId, "offer")).enabled).toBe(false);
    await expect(g.assertAgentGranted(orgId, "offer")).rejects.toThrow(g.NOT_GRANTED_MESSAGE);
    // Studio agents keep their own grants.
    expect(await g.agentGranted(orgId, "studio:anything")).toBe(true);
  });

  test("a locked agent never starts a run", async () => {
    const { ensureAgentsRegistered } = await import("../src/server/agents/index");
    ensureAgentsRegistered();
    const { startRun } = await import("../src/server/agents/runtime.server");
    await expect(
      startRun({ orgId, agentType: "offer", principalUserId: userId, goal: "Draft an offer." }),
    ).rejects.toThrow(g.NOT_GRANTED_MESSAGE);
  });

  test("the platform grants and revokes; both are audited and revoking keeps it enforced", async () => {
    expect(
      (await g.setAgentGrant({ orgId, agentType: "offer", granted: true, actorUserId: userId }))
        .changed,
    ).toBe(true);
    // Granting twice changes nothing.
    expect(
      (await g.setAgentGrant({ orgId, agentType: "offer", granted: true, actorUserId: userId }))
        .changed,
    ).toBe(false);
    expect((await loadPolicy(orgId, "offer")).enabled).toBe(true);
    expect((await g.agentGrants(orgId)).get("offer")).toBe("platform");

    await g.setAgentGrant({ orgId, agentType: "offer", granted: false, actorUserId: userId });
    expect(await g.agentGranted(orgId, "offer")).toBe(false);
    expect(await g.grantsEnforced(orgId)).toBe(true);

    const audit = await db
      .select({ action: auditLog.action, detail: auditLog.detail })
      .from(auditLog)
      .where(and(eq(auditLog.orgId, orgId), eq(auditLog.entityType, "org_agent_grant")));
    expect(audit.map((a) => a.action).sort()).toEqual([
      "platform.agent.granted",
      "platform.agent.revoked",
    ]);
    expect(audit.every((a) => (a.detail as { agentType?: string }).agentType === "offer")).toBe(
      true,
    );
    // Aditi's availability is not set per organisation.
    await expect(
      g.setAgentGrant({ orgId, agentType: "copilot", granted: false, actorUserId: userId }),
    ).rejects.toThrow();
  });

  test("agents a granted workflow uses are granted; the Voice Guard follows the phone agents", async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: "t", kind: "trigger", position: { x: 0, y: 0 }, data: { event: "manual" } },
        {
          id: "c",
          kind: "agent",
          position: { x: 0, y: 0 },
          data: { agentType: "screening_call", goal: "Call them." },
        },
      ],
      edges: [{ id: "1", source: "t", target: "c" }],
    };
    const [wf] = await db
      .insert(agentWorkflows)
      .values({
        name: `Grants ${stamp}`,
        graph,
        status: "published",
        version: 1,
        publishedVersion: 1,
      })
      .returning({ id: agentWorkflows.id });
    workflowId = wf!.id;
    await db.insert(agentWorkflowVersions).values({
      workflowId,
      version: 1,
      triggerEvent: "manual",
      graph,
      hash: "h",
      test: { version: 1, passed: true, at: "", runs: [] },
      approvedAt: new Date(),
    });
    expect(await g.agentGranted(orgId, "screening_call")).toBe(false);
    await db.insert(agentWorkflowGrants).values({ workflowId, orgId });
    g.invalidateAgentGrants(orgId);
    const grants = await g.agentGrants(orgId);
    expect(grants.get("screening_call")).toBe("workflow");
    expect(grants.get("voice_guard")).toBe("voice_guard");
  });

  test("approving a registration grants the standard hiring set, not the high-stakes agents", async () => {
    const n = await g.grantStandardSet(orgId, userId);
    expect(n).toBe(g.STANDARD_GRANTS.length);
    for (const t of g.STANDARD_GRANTS) expect(await g.agentGranted(orgId, t)).toBe(true);
    for (const t of ["offer", "negotiation_call", "onboarding", "evaluation", "labour_policy"])
      expect(await g.agentGranted(orgId, t)).toBe(false);
  });
});
