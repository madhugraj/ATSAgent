import { readFileSync } from "node:fs";
try {
  const dotEnv = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
  for (const line of dotEnv.split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !m[1]!.startsWith("DATABASE_URL") && process.env[m[1]!] === undefined)
      process.env[m[1]!] = m[2]!;
  }
} catch {
  // no .env.local — the caller exported everything.
}

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

import { NEXT_APPROVAL, nextApprovalFor } from "../src/lib/requisitions.server";
import { taskStep } from "../src/server/desk/desk.server";

describe("requisition approval levels", () => {
  test("three levels keep the DH → HR → CBO chain", () => {
    expect(nextApprovalFor("pending_dh", 3)).toBe("pending_hr");
    expect(nextApprovalFor("pending_hr", 3)).toBe("pending_cbo");
    expect(nextApprovalFor("pending_cbo", 3)).toBe("approved");
  });

  test("one level: the department head's approval is final", () => {
    expect(nextApprovalFor("pending_dh", 1)).toBe("approved");
    // Nothing else changes, and the shared table is untouched.
    expect(nextApprovalFor("draft", 1)).toBeUndefined();
    expect(NEXT_APPROVAL.pending_dh).toBe("pending_hr");
  });

  test("the desk card drops 'of 3' at one level", () => {
    const task = {
      kind: "gate",
      assigneeRole: "department_head",
      proposedAction: { args: { subject: { type: "requisition", expects: "pending_dh" } } },
    };
    expect(taskStep(task)).toBe("Approval 1 of 3 · Department head");
    expect(taskStep(task, { reqApprovalLevels: 1 })).toBe("Approval · Department head");
  });
});

/** Against the disposable database: the one-level path through the real cores. */
describe("one-level approval (database)", async () => {
  const { db } = await import("../src/server/db");
  const {
    agentEvents,
    jobDescriptions,
    orgMembers,
    organizations,
    requisitions,
    userRoles,
    users,
  } = await import("../drizzle/schema");
  const lifecycle = await import("../src/lib/requisitions.server");
  const stamp = Date.now();
  const dom = `rqlvl${stamp}.test`;
  let orgId = "";
  const userIds: Record<string, string> = {};

  async function person(name: string, roles: string[], isOwner = false) {
    const email = `${name}@${dom}`;
    const id = (await db.insert(users).values({ email }).returning({ id: users.id }))[0]!.id;
    await db
      .insert(orgMembers)
      .values({ orgId, userId: id, email, status: "active", isOwner } as never);
    if (roles.length)
      await db
        .insert(userRoles)
        .values(roles.map((role) => ({ userId: id, orgId, role }) as never));
    userIds[name] = id;
    return { orgId, userId: id, memberEmail: email };
  }
  async function req(status: string) {
    return (
      await db
        .insert(requisitions)
        .values({
          orgId,
          code: `RL${stamp}-${Math.random().toString(36).slice(2, 7)}`,
          title: "Data Engineer",
          location: "Chennai",
          status,
          createdBy: userIds["recruiter"],
        } as never)
        .returning({ id: requisitions.id })
    )[0]!.id;
  }
  const jd = {
    purpose: "Own pipelines.",
    responsibilities: "Build them.",
    must_have: ["SQL"],
    good_to_have: [],
    qualifications: "",
    success_factors: "",
    reporting_to: "",
    full_text: "Data Engineer",
  };
  let dh: Awaited<ReturnType<typeof person>>;
  let recruiter: Awaited<ReturnType<typeof person>>;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
      throw new Error("Refusing non-local database");
    orgId = (
      await db
        .insert(organizations)
        .values({ name: "Levels", slug: `rqlvl-${stamp}`, status: "active", reqApprovalLevels: 1 })
        .returning({ id: organizations.id })
    )[0]!.id;
    recruiter = await person("recruiter", ["recruiter"]);
    dh = await person("dh", ["department_head"]);
  });
  afterAll(async () => {
    await db.delete(organizations).where(eq(organizations.id, orgId));
    for (const id of Object.values(userIds)) await db.delete(users).where(eq(users.id, id));
  });

  test("the department head's approval is final; a waiting JD is approved with it", async () => {
    const id = await req("pending_dh");
    const waiting = await lifecycle.saveJobDescriptionCore(recruiter, { requisitionId: id, jd });
    expect(waiting.status).toBe("pending_dh");
    // The UI's DH button asks for pending_hr; the server decides the hop.
    const moved = await lifecycle.advanceRequisitionCore(dh, { id, status: "pending_hr" });
    expect(moved.to).toBe("approved");
    const [jdRow] = await db
      .select({ status: jobDescriptions.status })
      .from(jobDescriptions)
      .where(eq(jobDescriptions.id, waiting.id));
    expect(jdRow!.status).toBe("approved");
    const events = await db
      .select({ type: agentEvents.type })
      .from(agentEvents)
      .where(and(eq(agentEvents.orgId, orgId), eq(agentEvents.subjectId, waiting.id)));
    expect(events.map((e) => e.type)).toContain("jd.approved");
  });

  test("a recruiter still cannot approve", async () => {
    const id = await req("pending_dh");
    await expect(
      lifecycle.advanceRequisitionCore(recruiter, { id, status: "approved" }),
    ).rejects.toThrow();
  });

  test("a JD saved for an approved requisition is approved as it is saved", async () => {
    const id = await req("approved");
    const saved = await lifecycle.saveJobDescriptionCore(recruiter, { requisitionId: id, jd });
    expect(saved.status).toBe("approved");
  });

  test("a JD saved before approval still waits", async () => {
    const id = await req("draft");
    const saved = await lifecycle.saveJobDescriptionCore(recruiter, { requisitionId: id, jd });
    expect(saved.status).toBe("pending_dh");
  });

  test("three-level organisations are unchanged", async () => {
    await db.update(organizations).set({ reqApprovalLevels: 3 }).where(eq(organizations.id, orgId));
    const id = await req("pending_dh");
    expect((await lifecycle.advanceRequisitionCore(dh, { id, status: "pending_hr" })).to).toBe(
      "pending_hr",
    );
    await expect(
      lifecycle.advanceRequisitionCore(dh, { id: await req("pending_dh"), status: "approved" }),
    ).rejects.toThrow();
    const saved = await lifecycle.saveJobDescriptionCore(recruiter, {
      requisitionId: await req("approved"),
      jd,
    });
    expect(saved.status).toBe("pending_dh");
  });
});

/** Agent mode: a workflow's trigger sets the approval levels of the role it raises. */
describe("workflow approval levels (database)", async () => {
  const { db } = await import("../src/server/db");
  const { agentWorkflows, agentWorkflowVersions, auditLog, organizations, requisitions } =
    await import("../drizzle/schema");
  const lifecycle = await import("../src/lib/requisitions.server");
  const { stampApprovalLevels } = await import("../src/server/agents/workflows.server");
  const { WORKFLOW_TEMPLATES } = await import("../src/lib/workflow-templates");
  const stamp = Date.now();
  let orgId = "";
  let workflowId = "";
  const tpl = WORKFLOW_TEMPLATES.find((t) => t.id === "need-to-cv-matching-one-approval")!;

  async function req(status: string) {
    return (
      await db
        .insert(requisitions)
        .values({
          orgId,
          code: `WL${stamp}-${Math.random().toString(36).slice(2, 7)}`,
          title: "Data Engineer",
          location: "Chennai",
          status,
        } as never)
        .returning({ id: requisitions.id })
    )[0]!.id;
  }

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
      throw new Error("Refusing non-local database");
    orgId = (
      await db
        .insert(organizations)
        .values({ name: "WF levels", slug: `wflvl-${stamp}`, status: "active" })
        .returning({ id: organizations.id })
    )[0]!.id;
    const [wf] = await db
      .insert(agentWorkflows)
      .values({
        name: `One approval ${stamp}`,
        graph: tpl.graph,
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
      graph: tpl.graph,
      hash: "h",
      test: { version: 1, passed: true, at: "", runs: [] },
      approvedAt: new Date(),
    });
  });
  afterAll(async () => {
    await db.delete(auditLog).where(eq(auditLog.orgId, orgId));
    await db.delete(organizations).where(eq(organizations.id, orgId));
    await db.delete(agentWorkflows).where(eq(agentWorkflows.id, workflowId));
  });

  test("the template asks for department-head-only approval", () => {
    expect(tpl.graph.nodes.find((n) => n.kind === "trigger")?.data.approvalLevels).toBe(1);
  });

  test("the flow stamps one level on its role, audited; the org stays on three", async () => {
    const id = await req("pending_dh");
    expect(await lifecycle.approvalLevelsFor(orgId, id)).toBe(3);
    expect(await stampApprovalLevels({ orgId, workflowId, version: 1 }, id)).toBe(true);
    expect(await lifecycle.approvalLevelsFor(orgId, id)).toBe(1);
    expect(await lifecycle.reqApprovalLevels(orgId)).toBe(3);
    const audit = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.orgId, orgId), eq(auditLog.entityId, id)));
    expect(audit.map((a) => a.action)).toContain("requisition.approval_levels_set");
  });

  test("a role already past the department head is never re-stamped", async () => {
    const id = await req("pending_hr");
    expect(await stampApprovalLevels({ orgId, workflowId, version: 1 }, id)).toBe(false);
    expect(await lifecycle.approvalLevelsFor(orgId, id)).toBe(3);
  });
});
