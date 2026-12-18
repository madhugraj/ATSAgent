/**
 * One score per person and role ("pipeline score wins", owner decision).
 *
 * A person in the role's pipeline (an application exists) with a match score
 * shows that score — the latest one, with the recruiter's override verdict
 * beside it — everywhere: the role's shortlist, its order, score floor, funnel
 * counters and CSV. Everyone else keeps the pool ranking score
 * (profile_match_scores: the reviewed overall score, or the quick scan's score
 * before review), labelled "pool ranking".
 *
 * loadShortlist, matchFunnels and the shortlist CSV all read these expressions,
 * so they can never disagree. Every join carries the organisation predicate.
 */
import { and, desc, eq, sql } from "drizzle-orm";

import { applications, matchScores, profileMatchScores } from "@db/schema";
import { db } from "./db";

export type ScoreSource = "pipeline" | "pool_ranking";

/**
 * Lateral subquery: the latest match score of this profile_match_scores row's
 * application (same organisation, requisition and candidate), if any. Join it
 * with `.leftJoinLateral(pipe, sql\`true\`)` on a query over profileMatchScores.
 */
export function pipelineScore(orgId: string) {
  return db
    .select({
      score: sql<number | null>`${matchScores.overallScore}`.as("pipeline_score"),
      override: sql<"select" | "reject" | "hold" | null>`${matchScores.recruiterOverride}`.as(
        "pipeline_override",
      ),
    })
    .from(matchScores)
    .innerJoin(
      applications,
      and(eq(applications.id, matchScores.applicationId), eq(applications.orgId, orgId)),
    )
    .where(
      and(
        eq(matchScores.orgId, orgId),
        eq(applications.requisitionId, profileMatchScores.requisitionId),
        eq(applications.candidateId, profileMatchScores.candidateId),
      ),
    )
    .orderBy(desc(matchScores.computedAt), desc(matchScores.id))
    .limit(1)
    .as("pipe");
}

type Pipe = ReturnType<typeof pipelineScore>;

/** The score shown for the row: pipeline score, else the pool ranking score. */
export const effectiveScore = (pipe: Pipe) =>
  sql<number>`coalesce(${pipe.score}, ${profileMatchScores.overallScore}, round(${profileMatchScores.coarseScore} * 100)::int)`;

/**
 * The row has a checked score: a pipeline score, or a reviewed pool ranking.
 * Score floors and the Probable / Strong / Best counters only count these.
 */
export const hasCheckedScore = (pipe: Pipe) =>
  sql<boolean>`(${pipe.score} is not null or ${profileMatchScores.reviewStage} = 'judged')`;

/** Where the shown number came from. */
export const scoreSource = (pipe: Pipe) =>
  sql<ScoreSource>`case when ${pipe.score} is not null then 'pipeline' else 'pool_ranking' end`;
