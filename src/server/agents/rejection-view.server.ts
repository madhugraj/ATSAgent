import { and, eq, inArray, max } from "drizzle-orm";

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
): Promise<Map<string, RejectionCandidateView[]>> {
  const items = new Map<string, { applicationId: string; reason: string }[]>();
  for (const r of rows) {
    const subject = (
      r.proposedAction as {
        args?: { subject?: { type?: string; items?: { applicationId: string; reason: string }[] } };
      } | null
    )?.args?.subject;
    if (r.kind === "gate" && subject?.type === "rejection" && Array.isArray(subject.items))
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
        .filter((i) => byApp.has(i.applicationId))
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
        .sort((x, y) => (y.score ?? -1) - (x.score ?? -1)),
    );
  }
  return out;
}
