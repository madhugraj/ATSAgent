/**
 * Home page agent activity: what each of the organisation's agents did over
 * the last 7 days, and on which requisitions. Org-scoped, read-only, no AI.
 * Agents shown are the ones the organisation switched on plus any that ran.
 */
import { createServerFn } from "@tanstack/react-start";
import { and, eq, gte, inArray } from "drizzle-orm";

import { db } from "../server/db";
import { agentPolicies, agentRuns, applications, requisitions, stageEvents } from "@db/schema";
import { requireOrg } from "./auth.middleware";

/** Application sources written by agents (sourcing.server.ts AGENT_SOURCES). */
const AGENT_SOURCES = ["agent_talent_pool", "pool_match"];
const DAYS = 7;

export type AgentActivity = {
  agentType: string;
  enabled: boolean;
  runs: { done: number; failed: number; cancelled: number; active: number };
  /** Runs started per day, oldest first, DAYS points. */
  daily: number[];
  /** Concrete outcomes, each naming its requisitions. */
  outcomes: {
    label: string;
    count: number;
    requisitions: { id: string; title: string; count: number }[];
  }[];
};

export type HomeInsights = { days: number; agents: AgentActivity[] };

function dayIndex(d: Date, start: number): number {
  return Math.min(DAYS - 1, Math.max(0, Math.floor((d.getTime() - start) / 86_400_000)));
}

export const homeInsights = createServerFn({ method: "GET" })
  .middleware([requireOrg])
  .handler(async ({ context }): Promise<HomeInsights> => {
    const org = context.orgId;
    const now = new Date();
    const startMs =
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (DAYS - 1) * 86_400_000;
    const since = new Date(startMs);

    const [policies, runs, added, aiMoves, reqs] = await Promise.all([
      db
        .select({ agentType: agentPolicies.agentType, enabled: agentPolicies.enabled })
        .from(agentPolicies)
        .where(eq(agentPolicies.orgId, org)),
      db
        .select({
          agentType: agentRuns.agentType,
          status: agentRuns.status,
          createdAt: agentRuns.createdAt,
        })
        .from(agentRuns)
        .where(and(eq(agentRuns.orgId, org), gte(agentRuns.createdAt, since))),
      db
        .select({ source: applications.source, requisitionId: applications.requisitionId })
        .from(applications)
        .where(
          and(
            eq(applications.orgId, org),
            inArray(applications.source, AGENT_SOURCES),
            gte(applications.appliedAt, since),
          ),
        ),
      db
        .select({ toStage: stageEvents.toStage, requisitionId: applications.requisitionId })
        .from(stageEvents)
        .innerJoin(applications, eq(applications.id, stageEvents.applicationId))
        .where(
          and(
            eq(stageEvents.orgId, org),
            eq(applications.orgId, org),
            eq(stageEvents.actor, "ai"),
            gte(stageEvents.createdAt, since),
          ),
        ),
      db
        .select({ id: requisitions.id, title: requisitions.title })
        .from(requisitions)
        .where(eq(requisitions.orgId, org)),
    ]);

    const title = new Map(reqs.map((r) => [r.id, r.title]));
    const byReq = (ids: string[]) => {
      const m = new Map<string, number>();
      for (const id of ids) m.set(id, (m.get(id) ?? 0) + 1);
      return [...m.entries()]
        .map(([id, count]) => ({ id, title: title.get(id) ?? "Requisition", count }))
        .sort((a, b) => b.count - a.count);
    };
    const outcome = (label: string, ids: string[]) =>
      ids.length ? [{ label, count: ids.length, requisitions: byReq(ids) }] : [];

    const agents = new Map<string, AgentActivity>();
    const get = (type: string) => {
      let a = agents.get(type);
      if (!a) {
        a = {
          agentType: type,
          enabled: false,
          runs: { done: 0, failed: 0, cancelled: 0, active: 0 },
          daily: Array.from({ length: DAYS }, () => 0),
          outcomes: [],
        };
        agents.set(type, a);
      }
      return a;
    };

    for (const p of policies) if (p.agentType !== "*" && p.enabled) get(p.agentType).enabled = true;
    for (const r of runs) {
      const a = get(r.agentType);
      a.daily[dayIndex(r.createdAt, startMs)]! += 1;
      if (r.status === "done") a.runs.done += 1;
      else if (r.status === "failed") a.runs.failed += 1;
      else if (r.status === "cancelled") a.runs.cancelled += 1;
      else a.runs.active += 1;
    }

    // Outcomes the platform can attribute: candidates the Sourcing agent added
    // (its tool and its pool-match sweep) and stage moves the AI made.
    const sourced = added
      .filter((a) => a.source === "agent_talent_pool")
      .map((a) => a.requisitionId);
    const matched = added.filter((a) => a.source === "pool_match").map((a) => a.requisitionId);
    if (sourced.length || matched.length) {
      get("sourcing").outcomes.push(
        ...outcome("Candidates added from the talent pool", sourced),
        ...outcome("New CVs matched to roles", matched),
      );
    }
    const moved = (stage: string) =>
      aiMoves.filter((m) => m.toStage === stage).map((m) => m.requisitionId);
    const screened = moved("ai_screened");
    const shortlisted = moved("shortlisted");
    if (screened.length || shortlisted.length) {
      get("intake").outcomes.push(
        ...outcome("Candidates scored and screened", screened),
        ...outcome("Candidates shortlisted", shortlisted),
      );
    }

    const list = [...agents.values()]
      .filter((a) => a.enabled || a.daily.some(Boolean) || a.outcomes.length)
      .sort(
        (a, b) =>
          b.outcomes.reduce((s, o) => s + o.count, 0) -
            a.outcomes.reduce((s, o) => s + o.count, 0) ||
          b.daily.reduce((s, n) => s + n, 0) - a.daily.reduce((s, n) => s + n, 0),
      );
    return { days: DAYS, agents: list };
  });
