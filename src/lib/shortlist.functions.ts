/**
 * Ranked shortlists (plan rows 9–10, C2): requisitions ranked by profile
 * matching, each candidate's score breakdown, per-requirement verdicts with the
 * CV passages behind them, knock-outs and rationale; a recruiter shortlists or
 * rejects or holds. Decisions are recorded (audited, and as training feedback
 * when the organisation consented) — they never contact anyone. Org-scoped
 * throughout. The score shown per person is the pipeline score when there is
 * one, else the pool ranking (src/server/effective-score.server.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { candidates, profileMatchRuns, profileMatchScores, requisitions } from "@db/schema";
import { db } from "../server/db";
import { assertRole, requireOrg, type AppRole } from "./auth.middleware";
import { requireCapability } from "./capabilities.server";
import { evaluateRanking, type EvaluationResult } from "./shortlist-eval";
import { rerankRefusal } from "./shortlist";
import {
  DecisionInput,
  EMPTY_FUNNEL,
  ShortlistView,
  type MatchFunnel,
  loadShortlist,
  matchFunnels,
  recordShortlistDecision,
  shortlistCsv,
} from "./shortlist.server";
import {
  effectiveScore,
  hasCheckedScore,
  pipelineScore,
  scoreSource,
} from "../server/effective-score.server";

export type { EvaluationResult };
// Types only (erased): the pages read these shapes from here.
export type {
  MatchFunnel,
  ShortlistDecision,
  ShortlistFilter,
  ShortlistRow,
} from "./shortlist.server";
const RECRUITER_SIDE: AppRole[] = ["recruiter", "hr_head", "president_cbo"];

export type RankedRequisition = {
  id: string;
  title: string;
  code: string;
  status: string;
  /** False for a role with no ranking (a draft or one waiting for approval): "not ranked yet". */
  ranked: boolean;
  runStatus: string | null;
  /** Scores predate the role's current weights. */
  weightsStale: boolean;
  lastRunAt: string | null;
  funnel: MatchFunnel;
};

export const listRankedRequisitionsFn = createServerFn({ method: "GET" })
  .middleware([requireOrg, requireCapability("matching.shortlist")])
  .handler(async ({ context }): Promise<RankedRequisition[]> => {
    const rows = await db
      .select({
        id: requisitions.id,
        title: requisitions.title,
        code: requisitions.code,
        status: requisitions.status,
        runStatus: profileMatchRuns.status,
        lastRunAt: profileMatchRuns.lastRunAt,
        pool: profileMatchRuns.poolSize,
        weightsStamp: profileMatchRuns.weightsStamp,
        skills: requisitions.weightSkills,
        experience: requisitions.weightExperience,
        career: requisitions.weightCareer,
        impact: requisitions.weightImpact,
        education: requisitions.weightEducation,
        social: requisitions.weightSocial,
        custom: requisitions.customWeights,
      })
      .from(requisitions)
      .leftJoin(
        profileMatchRuns,
        and(
          eq(profileMatchRuns.requisitionId, requisitions.id),
          eq(profileMatchRuns.orgId, context.orgId),
        ),
      )
      .where(
        and(
          eq(requisitions.orgId, context.orgId),
          // Every ranked role, plus roles on their way to being ranked (a draft,
          // one waiting for approval, or approved but not ranked yet), so a
          // person sees them as "not ranked yet" instead of missing.
          or(
            isNotNull(profileMatchRuns.requisitionId),
            inArray(requisitions.status, [
              "draft",
              "pending_dh",
              "pending_hr",
              "pending_cbo",
              "approved",
            ]),
          ),
        ),
      )
      .orderBy(desc(requisitions.createdAt));
    if (!rows.length) return [];
    const funnels = await matchFunnels(
      context.orgId,
      rows.map((r) => r.id),
    );
    const { weightsStale } = await import("../server/candidates/profile-match.server");
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      code: r.code,
      status: r.status,
      ranked: r.runStatus != null && r.lastRunAt != null,
      runStatus: r.runStatus,
      // No run yet (left join): nothing was scored, so nothing is stale.
      weightsStale:
        r.runStatus != null &&
        r.weightsStamp != null &&
        weightsStale({ status: r.runStatus, weightsStamp: r.weightsStamp }, r),
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      funnel: funnels.get(r.id) ?? { ...EMPTY_FUNNEL, scanned: r.pool ?? 0 },
    }));
  });

export const getShortlistFn = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.shortlist")])
  .validator((d: unknown) => ShortlistView.parse(d))
  .handler(async ({ data, context }) => {
    const { assertRequisitionInOrg } = await import("../server/guards");
    await assertRequisitionInOrg(data.requisitionId, context.orgId);
    return loadShortlist(context.orgId, data.requisitionId, data.filter, data.limit, data.minScore);
  });

/**
 * A candidate's score on each role's shortlist, for the candidate profile: the
 * same number the role's shortlist shows (pipeline score wins), so a role with
 * no pipeline score yet can show its pool ranking, labelled as such.
 */
export const candidateRoleScoresFn = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.shortlist")])
  .validator((d: unknown) => z.object({ candidateId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const pipe = pipelineScore(context.orgId);
    const rows = await db
      .select({
        requisitionId: profileMatchScores.requisitionId,
        score: effectiveScore(pipe),
        source: scoreSource(pipe),
        checked: hasCheckedScore(pipe),
      })
      .from(profileMatchScores)
      .leftJoinLateral(pipe, sql`true`)
      .where(
        and(
          eq(profileMatchScores.orgId, context.orgId),
          eq(profileMatchScores.candidateId, data.candidateId),
        ),
      );
    return rows.map((r) => ({ ...r, score: Number(r.score) }));
  });

export const decideShortlistFn = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.shortlist")])
  .validator((d: unknown) => DecisionInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertRole(context.userId, context.orgId, RECRUITER_SIDE);
    return recordShortlistDecision(context, data);
  });

export const rerankFn = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.shortlist")])
  .validator((d: unknown) => z.object({ requisitionId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertRole(context.userId, context.orgId, RECRUITER_SIDE);
    const { assertRequisitionInOrg } = await import("../server/guards");
    await assertRequisitionInOrg(data.requisitionId, context.orgId);
    // Only an approved requisition is ranked: refuse the rest with a reason the
    // person can act on, instead of queueing a run the ranker will skip.
    const [req] = await db
      .select({ status: requisitions.status })
      .from(requisitions)
      .where(and(eq(requisitions.id, data.requisitionId), eq(requisitions.orgId, context.orgId)))
      .limit(1);
    const refusal = rerankRefusal(req?.status);
    if (refusal) throw new Error(refusal);
    const { requestRequisitionMatch } = await import("../server/candidates/profile-match.server");
    await requestRequisitionMatch(context.orgId, data.requisitionId);
    return { ok: true as const };
  });

/**
 * CSV of the ranked list with decisions, for sharing outside the app. It reads
 * the same rows, in the same order, as the page it was downloaded from
 * (loadShortlist with the page's filter, score floor and length), so the file
 * and the screen never disagree.
 */
export const shortlistCsvFn = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.shortlist")])
  .validator((d: unknown) => ShortlistView.parse(d))
  .handler(async ({ data, context }) => {
    const { assertRequisitionInOrg } = await import("../server/guards");
    await assertRequisitionInOrg(data.requisitionId, context.orgId);
    const csv = await shortlistCsv(context.orgId, data);
    const { writeAudit } = await import("../server/audit");
    void writeAudit({
      actor: context.memberEmail,
      actorUserId: context.userId,
      orgId: context.orgId,
      action: "shortlist.exported",
      entityType: "requisition",
      entityId: data.requisitionId,
    });
    return { csv };
  });

/**
 * Evaluation (C3): compare our ranking with people the organisation actually
 * shortlisted or placed for this role (emails or full names, one per line).
 * Read-only; nothing is stored.
 */
export const evaluateShortlistFn = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.shortlist")])
  .validator((d: unknown) =>
    z
      .object({
        requisitionId: z.string().uuid(),
        entries: z.array(z.string().trim().min(2).max(200)).min(1).max(500),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<EvaluationResult> => {
    const { assertRequisitionInOrg } = await import("../server/guards");
    await assertRequisitionInOrg(data.requisitionId, context.orgId);
    const ranked = await db
      .select({ id: candidates.id, name: candidates.fullName, email: candidates.email })
      .from(profileMatchScores)
      .innerJoin(candidates, eq(candidates.id, profileMatchScores.candidateId))
      .where(
        and(
          eq(profileMatchScores.orgId, context.orgId),
          eq(profileMatchScores.requisitionId, data.requisitionId),
          eq(candidates.orgId, context.orgId),
        ),
      )
      .orderBy(
        sql`${profileMatchScores.overallScore} desc nulls last`,
        asc(profileMatchScores.coarseRank),
      );
    return evaluateRanking(
      ranked.map((r) => ({ name: r.name, email: r.email })),
      data.entries,
    );
  });
