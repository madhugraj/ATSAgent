/**
 * Per-organisation agent grants (migration 0109).
 *
 * An organisation may run a stock agent only when it is granted:
 *   - the platform super admin granted it (`org_agent_grants`), or
 *   - a workflow granted to the organisation uses it (derived, no row), or
 *   - it is always available (Aditi, and the Voice Guard: a call that happened
 *     must always be reviewed).
 * Agent studio agents keep their own grants (blueprints.server). Everything
 * else is shown to the organisation as locked and cannot be switched on or run.
 *
 * Enforcement starts once the organisation has any grant row (live or revoked):
 * migration 0109 gives every existing organisation one (Aditi's) and a new
 * registration gets one when it is created, so every real tenant is enforced.
 * An organisation with no rows at all (agent eval sandboxes, test fixtures)
 * keeps the pre-grant behaviour — the capability profile's "no row = full
 * pipeline" precedent.
 *
 * Enforced server-side in loadPolicy (enabled = enabled && granted), startRun
 * and each run leg (runtime.server), and saveAgentPolicy. Grant changes are
 * platform-admin only and audited.
 */
import { and, eq, isNotNull, isNull } from "drizzle-orm";

import { db } from "../db";
import {
  agentWorkflowGrants,
  agentWorkflows,
  agentWorkflowVersions,
  orgAgentGrants,
} from "@db/schema";

/**
 * Available to every organisation without a grant: Aditi, and the Voice Guard —
 * a call that happened must always be reviewed, whatever else is granted.
 */
export const ALWAYS_GRANTED: ReadonlySet<string> = new Set(["copilot", "voice_guard"]);

/** The agent each kind of phone call runs as (the dispatcher checks its grant before dialling). */
export const CALL_AGENT: Record<string, string> = {
  screening: "screening_call",
  scheduling: "scheduling_call",
  confirmation: "confirmation_call",
  panel_check: "panel_check_call",
  negotiation: "negotiation_call",
};

/**
 * Granted when the platform approves a new organisation: the core hiring
 * pipeline. Phone calls, offers, onboarding, evaluation and labour policy stay
 * locked until the platform grants them.
 */
export const STANDARD_GRANTS = [
  "requisition",
  "jd",
  "publishing",
  "intake",
  "screening",
  "sourcing",
  "distribution",
  "followup",
  "interview",
  "org_context",
  "expert_interview",
] as const;

export const NOT_GRANTED_MESSAGE =
  "This agent is not enabled for your organisation — ask your platform admin to enable it.";

export type GrantSource = "always" | "platform" | "workflow";

const isStudio = (t: string) => t.startsWith("studio:");

/* Per-process cache, like capabilities: a change applies here at once
 * (invalidated) and on other instances within GRANT_CACHE_MS. */
const GRANT_CACHE_MS = 30_000;
const cache = new Map<string, { at: number; value: Map<string, GrantSource>; enforced: boolean }>();

export function invalidateAgentGrants(orgId: string): void {
  cache.delete(orgId);
}

/** Every stock agent the organisation may run, with why. */
export async function agentGrants(orgId: string): Promise<Map<string, GrantSource>> {
  return (await load(orgId)).value;
}

/** Whether grants apply to the organisation (it has any grant row, live or revoked). */
export async function grantsEnforced(orgId: string): Promise<boolean> {
  return (await load(orgId)).enforced;
}

async function load(orgId: string) {
  const hit = cache.get(orgId);
  if (hit && Date.now() - hit.at < GRANT_CACHE_MS) return hit;
  const out = new Map<string, GrantSource>();
  for (const t of ALWAYS_GRANTED) out.set(t, "always");
  const rows = await db
    .select({ agentType: orgAgentGrants.agentType, revokedAt: orgAgentGrants.revokedAt })
    .from(orgAgentGrants)
    .where(eq(orgAgentGrants.orgId, orgId));
  for (const r of rows) if (!r.revokedAt && !out.has(r.agentType)) out.set(r.agentType, "platform");
  // Agents the organisation's granted, published workflows use.
  const graphs = await db
    .select({ graph: agentWorkflowVersions.graph })
    .from(agentWorkflowVersions)
    .innerJoin(
      agentWorkflows,
      // Every approved version, not just the published one: a run pinned to an
      // older version keeps the agents it was started with.
      and(
        eq(agentWorkflows.id, agentWorkflowVersions.workflowId),
        isNotNull(agentWorkflowVersions.approvedAt),
      ),
    )
    .innerJoin(
      agentWorkflowGrants,
      and(
        eq(agentWorkflowGrants.workflowId, agentWorkflows.id),
        eq(agentWorkflowGrants.orgId, orgId),
        isNull(agentWorkflowGrants.revokedAt),
      ),
    );
  for (const g of graphs)
    for (const n of g.graph?.nodes ?? [])
      if (n.kind === "agent" && n.data.agentType && !out.has(n.data.agentType))
        out.set(n.data.agentType, "workflow");
  const entry = { at: Date.now(), value: out, enforced: rows.length > 0 };
  cache.set(orgId, entry);
  return entry;
}

/** Whether the organisation may run this agent (studio agents: their own grants decide). */
export async function agentGranted(orgId: string, agentType: string): Promise<boolean> {
  if (isStudio(agentType)) return true;
  const g = await load(orgId);
  return !g.enforced || g.value.has(agentType);
}

/** Throw the plain-language refusal when the agent is not granted. */
export async function assertAgentGranted(orgId: string, agentType: string): Promise<void> {
  if (!(await agentGranted(orgId, agentType))) throw new Error(NOT_GRANTED_MESSAGE);
}

/**
 * Grant or revoke one stock agent for an organisation (platform admin only —
 * the caller checks). Revoking leaves the organisation's settings row as it
 * is; the agent simply stops being able to run. Audited.
 */
export async function setAgentGrant(input: {
  orgId: string;
  agentType: string;
  granted: boolean;
  actorUserId: string;
}): Promise<{ changed: boolean }> {
  if (isStudio(input.agentType) || ALWAYS_GRANTED.has(input.agentType))
    throw new Error("This agent's availability is not set here.");
  let changed = false;
  let rowId: string | null = null;
  if (input.granted) {
    const made = await db
      .insert(orgAgentGrants)
      .values({ orgId: input.orgId, agentType: input.agentType, grantedBy: input.actorUserId })
      .onConflictDoNothing()
      .returning({ id: orgAgentGrants.id });
    changed = made.length > 0;
    rowId = made[0]?.id ?? null;
  } else {
    const gone = await db
      .update(orgAgentGrants)
      .set({ revokedAt: new Date(), revokedBy: input.actorUserId })
      .where(
        and(
          eq(orgAgentGrants.orgId, input.orgId),
          eq(orgAgentGrants.agentType, input.agentType),
          isNull(orgAgentGrants.revokedAt),
        ),
      )
      .returning({ id: orgAgentGrants.id });
    changed = gone.length > 0;
    rowId = gone[0]?.id ?? null;
  }
  invalidateAgentGrants(input.orgId);
  if (changed) {
    const { writeAudit } = await import("../audit");
    await writeAudit({
      actor: `user:${input.actorUserId}`,
      actorUserId: input.actorUserId,
      orgId: input.orgId,
      action: input.granted ? "platform.agent.granted" : "platform.agent.revoked",
      entityType: "org_agent_grant",
      entityId: rowId,
      detail: { agentType: input.agentType },
    });
  }
  return { changed };
}

/**
 * A new registration: record Aditi's grant so the organisation is enforced from
 * the start (every other agent locked until approval grants the standard set).
 */
export async function startEnforcing(orgId: string): Promise<void> {
  await db.insert(orgAgentGrants).values({ orgId, agentType: "copilot" }).onConflictDoNothing();
  invalidateAgentGrants(orgId);
}

/** Grant the standard hiring set (on approving a new organisation). */
export async function grantStandardSet(orgId: string, actorUserId: string): Promise<number> {
  let n = 0;
  for (const agentType of STANDARD_GRANTS)
    if ((await setAgentGrant({ orgId, agentType, granted: true, actorUserId })).changed) n += 1;
  return n;
}
