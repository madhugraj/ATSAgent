import { and, eq, inArray, max } from "drizzle-orm";

import { metaLine } from "@/lib/meta-line";
import { applications, candidates, matchScores } from "@db/schema";
import { STAGE_LABEL } from "@/lib/lifecycle";
import { db } from "../db";

export type RejectionCandidateView = {
  applicationId: string;
  name: string;
  /** Latest overall match score (0–100), when the candidate was scored. */
  score: number | null;
  stage: string;
  reason: string;
};

/** The candidates of each open rejection batch, with names, scores and stages (org-scoped). */
export async function rejectionRows(
  orgId: string,
  rows: { id: string; kind: string; proposedAction: unknown }[],
  type: "rejection" | "shortlist" = "rejection",
): Promise<Map<string, RejectionCandidateView[]>> {
  const items = new Map<string, { applicationId: string; reason: string; expects?: string }[]>();
  for (const r of rows) {
    const subject = (
      r.proposedAction as {
        args?: {
          subject?: {
            type?: string;
            items?: { applicationId: string; reason: string; expects?: string }[];
          };
        };
      } | null
    )?.args?.subject;
    if (r.kind === "gate" && subject?.type === type && Array.isArray(subject.items))
      items.set(r.id, subject.items);
  }
  const out = new Map<string, RejectionCandidateView[]>();
  const ids = [...new Set([...items.values()].flat().map((i) => i.applicationId))];
  if (!ids.length) return out;
  const apps = await db
    .select({ id: applications.id, stage: applications.stage, name: candidates.fullName })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .where(and(eq(applications.orgId, orgId), inArray(applications.id, ids)));
  const scores = await db
    .select({ id: matchScores.applicationId, score: max(matchScores.overallScore) })
    .from(matchScores)
    .where(and(eq(matchScores.orgId, orgId), inArray(matchScores.applicationId, ids)))
    .groupBy(matchScores.applicationId);
  const byApp = new Map(apps.map((a) => [a.id, a]));
  const scoreOf = new Map(scores.map((x) => [x.id, x.score]));
  for (const [taskId, list] of items) {
    out.set(
      taskId,
      list
        // Someone who moved on since the batch was proposed is skipped on
        // approval (runtime applyDecision), so the card must not count them.
        .filter((i) => {
          const a = byApp.get(i.applicationId);
          return a !== undefined && (!i.expects || a.stage === i.expects);
        })
        .map((i) => {
          const a = byApp.get(i.applicationId)!;
          return {
            applicationId: i.applicationId,
            name: a.name,
            score: scoreOf.get(i.applicationId) ?? null,
            stage: STAGE_LABEL[a.stage as keyof typeof STAGE_LABEL] ?? a.stage,
            reason: i.reason,
          };
        })
        // A shortlist keeps the agent's rank order; a rejection batch reads best first.
        .sort((x, y) => (type === "shortlist" ? 0 : (y.score ?? -1) - (x.score ?? -1))),
    );
  }
  return out;
}

export type PickCandidateView = {
  id: string;
  name: string;
  /** Experience and location, as a person scans a list. */
  detail: string;
};

/**
 * An approval that names candidates (invite past candidates, add to a role,
 * send to a client): who they are, so the reviewer ticks people instead of
 * reading IDs. `field` is the argument the ticked ids go back in; `argsJson` is
 * the whole proposed call, so approving a subset sends it unchanged otherwise.
 */
export type CandidatePick = {
  field: "candidateIds";
  /** The whole proposed call's arguments, as JSON (sent back with the ticked ids). */
  argsJson: string;
  rows: PickCandidateView[];
};

export async function candidatePicks(
  orgId: string,
  rows: { id: string; kind: string; proposedAction: unknown }[],
): Promise<Map<string, CandidatePick>> {
  const wanted = new Map<string, { args: Record<string, unknown>; ids: string[] }>();
  for (const r of rows) {
    const args = (r.proposedAction as { args?: Record<string, unknown> } | null)?.args;
    const ids = args?.["candidateIds"];
    if (
      r.kind === "approval" &&
      args &&
      Array.isArray(ids) &&
      ids.length &&
      ids.every((x) => typeof x === "string")
    )
      wanted.set(r.id, { args, ids: ids as string[] });
  }
  const out = new Map<string, CandidatePick>();
  const all = [...new Set([...wanted.values()].flatMap((w) => w.ids))].filter((x) =>
    /^[0-9a-f-]{36}$/i.test(x),
  );
  if (!all.length) return out;
  const people = await db
    .select({
      id: candidates.id,
      name: candidates.fullName,
      location: candidates.location,
      years: candidates.experienceYears,
    })
    .from(candidates)
    .where(and(eq(candidates.orgId, orgId), inArray(candidates.id, all)));
  const byId = new Map(people.map((p) => [p.id, p]));
  for (const [taskId, w] of wanted) {
    const list = w.ids
      .filter((id) => byId.has(id))
      .map((id) => {
        const p = byId.get(id)!;
        const yrs = p.years != null && Number(p.years) > 0 ? `${Number(p.years)} yrs` : null;
        return { id, name: p.name, detail: metaLine([yrs, p.location]) };
      });
    if (list.length)
      out.set(taskId, { field: "candidateIds", argsJson: JSON.stringify(w.args), rows: list });
  }
  return out;
}
