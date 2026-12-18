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

import {
  applications,
  candidateCvVersions,
  candidates,
  profileMatchRuns,
  profileMatchScores,
  requisitions,
  type MatchFactor,
  type MatchKnockout,
  type MatchRequirement,
} from "@db/schema";
import { db } from "../server/db";
import { assertRole, requireOrg, type AppRole } from "./auth.middleware";
import { requireCapability } from "./capabilities.server";
import { evaluateRanking, type EvaluationResult } from "./shortlist-eval";
import { holdReasonRefusal, rankingProblem, rerankRefusal } from "./shortlist";
import { PROBABLE_FIT, STRONG_FIT } from "../server/candidates/profile-match.server";
import {
  effectiveScore,
  hasCheckedScore,
  pipelineScore,
  scoreSource,
  type ScoreSource,
} from "../server/effective-score.server";

export type { EvaluationResult };

const RECRUITER_SIDE: AppRole[] = ["recruiter", "hr_head", "president_cbo"];

/**
 * One role's matching funnel — the single source for every page that shows
 * these numbers (Shortlists, a role's shortlist, the matching page's pool), so
 * the same record never shows two different counts.
 */
export type MatchFunnel = {
  /** CVs scanned on the last ranking run. */
  scanned: number;
  /** The quick scan found evidence for at least half the must-haves. */
  keyword: number;
  /** Reviewed by the AI against every requirement. */
  checked: number;
  /** Still to be reviewed: keyword matches and everyone within the review reach. */
  waiting: number;
  /** Checked score (pipeline score, else reviewed ranking) STRONG_FIT or more. */
  strong: number;
  /** Checked score PROBABLE_FIT or more (includes strong). */
  probable: number;
  /** Probable people already in the role's pipeline. */
  probableInPipeline: number;
  shortlisted: number;
  /** On hold, with a reason. */
  held: number;
  /** Best checked score. */
  best: number | null;
};

export const EMPTY_FUNNEL: MatchFunnel = {
  scanned: 0,
  keyword: 0,
  checked: 0,
  waiting: 0,
  strong: 0,
  probable: 0,
  probableInPipeline: 0,
  shortlisted: 0,
  held: 0,
  best: null,
};

export async function matchFunnels(
  orgId: string,
  requisitionIds: string[],
): Promise<Map<string, MatchFunnel>> {
  if (!requisitionIds.length) return new Map();
  // The same score every shortlist row shows: pipeline score wins.
  const pipe = pipelineScore(orgId);
  const score = effectiveScore(pipe);
  const checked = hasCheckedScore(pipe);
  const rows = await db
    .select({
      requisitionId: profileMatchScores.requisitionId,
      scanned: sql<number>`max(${profileMatchRuns.poolSize})::int`,
      keyword: sql<number>`count(*) filter (where ${profileMatchScores.likelyMatch})::int`,
      // Checked = has a checked score (the pipeline score or the AI review), the
      // same test Strong / Probable / Best use, so the counters agree.
      checked: sql<number>`count(*) filter (where ${checked})::int`,
      waiting: sql<number>`count(*) filter (where not ${checked} and (${profileMatchScores.likelyMatch} or ${profileMatchScores.coarseRank} <= ${profileMatchRuns.reviewReach}))::int`,
      strong: sql<number>`count(*) filter (where ${checked} and ${score} >= ${STRONG_FIT})::int`,
      probable: sql<number>`count(*) filter (where ${checked} and ${score} >= ${PROBABLE_FIT})::int`,
      probableInPipeline: sql<number>`count(*) filter (where ${checked} and ${score} >= ${PROBABLE_FIT} and exists (
        select 1 from applications a where a.org_id = ${orgId}
          and a.requisition_id = ${profileMatchScores.requisitionId}
          and a.candidate_id = ${profileMatchScores.candidateId}))::int`,
      shortlisted: sql<number>`count(*) filter (where ${profileMatchScores.decision} = 'shortlisted')::int`,
      held: sql<number>`count(*) filter (where ${profileMatchScores.decision} = 'held')::int`,
      best: sql<number | null>`max(${score}) filter (where ${checked})`,
    })
    .from(profileMatchScores)
    .innerJoin(
      profileMatchRuns,
      eq(profileMatchRuns.requisitionId, profileMatchScores.requisitionId),
    )
    .leftJoinLateral(pipe, sql`true`)
    .where(
      and(
        eq(profileMatchScores.orgId, orgId),
        eq(profileMatchRuns.orgId, orgId),
        inArray(profileMatchScores.requisitionId, requisitionIds),
      ),
    )
    .groupBy(profileMatchScores.requisitionId);
  return new Map(rows.map(({ requisitionId, ...f }) => [requisitionId, f]));
}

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

export type ShortlistRow = {
  candidateId: string;
  name: string;
  location: string | null;
  experienceYears: number;
  currentRole: string | null;
  rank: number;
  /** The one score for this person and role: the pipeline score when there is one. */
  score: number;
  /** "pipeline": the role's match score; "pool_ranking": shown labelled "pool ranking". */
  scoreSource: ScoreSource;
  /** The recruiter's override verdict on the pipeline score, if any. */
  override: "select" | "reject" | "hold" | null;
  /** The pool ranking reviewed this person's requirements (the evidence below). */
  reviewed: boolean;
  factors: MatchFactor[];
  requirements: MatchRequirement[];
  knockouts: MatchKnockout[];
  rationale: string | null;
  decision: ShortlistDecision | null;
  decisionNote: string | null;
};

export type ShortlistDecision = "shortlisted" | "rejected" | "held";
export type ShortlistFilter = "all" | "open" | ShortlistDecision;

/**
 * One requisition's ranked shortlist, org-scoped. Shared by the shortlist page
 * and the intake agent's read-only get_ranked_shortlist tool. The caller has
 * already checked the requisition belongs to the organisation.
 */
export async function loadShortlist(
  orgId: string,
  requisitionId: string,
  filter: ShortlistFilter = "all",
  limit = 100,
  /** Only people with a checked score (pipeline, or reviewed ranking) of at least this. */
  minScore?: number,
) {
  const [req] = await db
    .select({
      id: requisitions.id,
      title: requisitions.title,
      code: requisitions.code,
      status: requisitions.status,
      skills: requisitions.weightSkills,
      experience: requisitions.weightExperience,
      career: requisitions.weightCareer,
      impact: requisitions.weightImpact,
      education: requisitions.weightEducation,
      social: requisitions.weightSocial,
      custom: requisitions.customWeights,
    })
    .from(requisitions)
    .where(and(eq(requisitions.id, requisitionId), eq(requisitions.orgId, orgId)));
  const [run] = await db
    .select()
    .from(profileMatchRuns)
    .where(
      and(eq(profileMatchRuns.requisitionId, requisitionId), eq(profileMatchRuns.orgId, orgId)),
    );
  const pipe = pipelineScore(orgId);
  const score = effectiveScore(pipe);
  const checked = hasCheckedScore(pipe);
  const where = [
    eq(profileMatchScores.orgId, orgId),
    eq(profileMatchScores.requisitionId, requisitionId),
  ];
  if (filter === "open") where.push(sql`${profileMatchScores.decision} is null`);
  else if (filter !== "all") where.push(eq(profileMatchScores.decision, filter));
  if (minScore != null) where.push(sql`${checked} and ${score} >= ${minScore}`);
  const rows = await db
    .select({
      s: profileMatchScores,
      score,
      source: scoreSource(pipe),
      override: pipe.override,
      name: candidates.fullName,
      location: candidates.location,
      experienceYears: candidates.experienceYears,
      currentEmployer: candidates.currentEmployer,
    })
    .from(profileMatchScores)
    .innerJoin(candidates, eq(candidates.id, profileMatchScores.candidateId))
    .leftJoinLateral(pipe, sql`true`)
    .where(and(...where, eq(candidates.orgId, orgId)))
    // Checked scores first, highest first; then the rest in quick-scan order.
    .orderBy(
      sql`${checked} desc`,
      sql`${score} desc`,
      asc(profileMatchScores.coarseRank),
      asc(profileMatchScores.candidateId),
    )
    .limit(limit);
  const out: ShortlistRow[] = rows.map((r, i) => ({
    candidateId: r.s.candidateId,
    name: r.name,
    location: r.location,
    experienceYears: Number(r.experienceYears) || 0,
    currentRole: r.currentEmployer,
    rank: i + 1,
    score: Number(r.score),
    scoreSource: r.source,
    override: r.override ?? null,
    reviewed: r.s.reviewStage === "judged",
    factors: r.s.factors,
    requirements: r.s.requirements,
    knockouts: r.s.knockouts,
    rationale: r.s.rationale,
    decision: r.s.decision,
    decisionNote: r.s.decisionNote,
  }));
  // Version file names for the cited passages.
  const versionIds = [
    ...new Set(
      out.flatMap((r) => r.requirements.flatMap((q) => q.evidence.map((e) => e.versionId))),
    ),
  ];
  const versions = versionIds.length
    ? await db
        .select({ id: candidateCvVersions.id, fileName: candidateCvVersions.fileName })
        .from(candidateCvVersions)
        .where(
          and(eq(candidateCvVersions.orgId, orgId), inArray(candidateCvVersions.id, versionIds)),
        )
    : [];
  const { weightsStale } = await import("../server/candidates/profile-match.server");
  const { skills, experience, career, impact, education, social, custom, ...requisition } = req!;
  return {
    requisition,
    run: run
      ? {
          status: run.status,
          pool: run.poolSize,
          lastRunAt: run.lastRunAt?.toISOString() ?? null,
          /** Why the last run ranked nothing, in plain words (null when it ran, or is running). */
          problem:
            run.status === "queued" || run.status === "running"
              ? null
              : rankingProblem(run.lastError),
          /** Scored with earlier weights than the role has now (and not re-ranking yet). */
          weightsStale: weightsStale(run, {
            skills,
            experience,
            career,
            impact,
            education,
            social,
            custom,
          }),
        }
      : null,
    versionNames: Object.fromEntries(versions.map((v) => [v.id, v.fileName ?? "CV"])),
    rows: out,
    funnel:
      (await matchFunnels(orgId, [requisitionId])).get(requisitionId) ??
      ({ ...EMPTY_FUNNEL, scanned: run?.poolSize ?? 0 } satisfies MatchFunnel),
  };
}

/** Which rows of a shortlist: the page and its CSV read the same ones. */
const ShortlistView = z.object({
  requisitionId: z.string().uuid(),
  filter: z.enum(["all", "shortlisted", "rejected", "held", "open"]).default("all"),
  limit: z.number().int().min(10).max(5000).default(100),
  minScore: z.number().int().min(0).max(100).optional(),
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

const DecisionInput = z.object({
  requisitionId: z.string().uuid(),
  candidateId: z.string().uuid(),
  decision: z.enum(["shortlisted", "rejected", "held", "clear"]),
  note: z.string().trim().max(1000).nullish(),
});

export const decideShortlistFn = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.shortlist")])
  .validator((d: unknown) => DecisionInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertRole(context.userId, context.orgId, RECRUITER_SIDE);
    return recordShortlistDecision(context, data);
  });

/**
 * Record one shortlist decision (shortlist, reject, hold with a reason, or
 * clear). The caller has checked the person's role (decideShortlistFn).
 */
export async function recordShortlistDecision(
  context: { orgId: string; userId: string; memberEmail: string },
  data: z.infer<typeof DecisionInput>,
) {
  const refusal = holdReasonRefusal(data.decision, data.note);
  if (refusal) throw new Error(refusal);
  const { assertRequisitionInOrg } = await import("../server/guards");
  await assertRequisitionInOrg(data.requisitionId, context.orgId);
  const decision = data.decision === "clear" ? null : data.decision;
  // Shortlisting adds the person to the role's pipeline: a closed role takes
  // nobody new (the same rule as Add to pipeline).
  if (decision === "shortlisted") {
    const [req] = await db
      .select({ status: requisitions.status })
      .from(requisitions)
      .where(and(eq(requisitions.id, data.requisitionId), eq(requisitions.orgId, context.orgId)))
      .limit(1);
    if (req?.status === "closed") {
      const { CLOSED_ROLE_ADD_MESSAGE } = await import("./pipeline.server");
      throw new Error(CLOSED_ROLE_ADD_MESSAGE);
    }
  }
  const [row] = await db
    .update(profileMatchScores)
    .set({
      decision,
      decisionNote: data.note ?? null,
      decidedBy: decision ? context.userId : null,
      decidedAt: decision ? new Date() : null,
    })
    .where(
      and(
        eq(profileMatchScores.orgId, context.orgId),
        eq(profileMatchScores.requisitionId, data.requisitionId),
        eq(profileMatchScores.candidateId, data.candidateId),
      ),
    )
    .returning();
  if (!row) throw new Error("That candidate is not ranked for this role.");

  // A shortlisted person joins the role's pipeline the way pool matches do
  // (default stage, no message); an existing application is left exactly as it is.
  if (decision === "shortlisted")
    await db
      .insert(applications)
      .values({
        orgId: context.orgId,
        requisitionId: data.requisitionId,
        candidateId: data.candidateId,
        source: "profile_match",
      })
      .onConflictDoNothing();

  const { writeAudit } = await import("../server/audit");
  void writeAudit({
    actor: context.memberEmail,
    actorUserId: context.userId,
    orgId: context.orgId,
    action: `shortlist.${data.decision}`,
    entityType: "requisition",
    entityId: data.requisitionId,
    // The pool ranking's score and, for a hold, its reason (Undo clears the
    // reason from the row; the trail keeps it).
    detail: {
      candidateId: data.candidateId,
      poolScore: row.overallScore,
      ...(decision === "held" ? { reason: data.note ?? null } : {}),
    },
  });
  if (decision) {
    const { captureFeedback } = await import("../server/training/capture.server");
    void captureFeedback({
      orgId: context.orgId,
      source: "shortlist_decision",
      label: decision,
      reason: data.note ?? null,
      original: {
        score: row.overallScore,
        rank: row.coarseRank,
        requirements: row.requirements.map((r) => ({
          requirement: r.requirement,
          verdict: r.verdict,
        })),
      },
      corrected: { decision },
      requisitionId: data.requisitionId,
      candidateId: data.candidateId,
      actorUserId: context.userId,
    });
  }
  return { ok: true as const };
}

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

/** The shortlist CSV for one view (the page's tab, score floor and length). */
export async function shortlistCsv(orgId: string, data: z.infer<typeof ShortlistView>) {
  const view = await loadShortlist(
    orgId,
    data.requisitionId,
    data.filter,
    data.limit,
    data.minScore,
  );
  const ids = view.rows.map((r) => r.candidateId);
  const emails = new Map(
    (ids.length
      ? await db
          .select({ id: candidates.id, email: candidates.email })
          .from(candidates)
          .where(and(eq(candidates.orgId, orgId), inArray(candidates.id, ids)))
      : []
    ).map((c) => [c.id, c.email]),
  );
  const rows = view.rows.map((r) => ({
    rank: r.rank,
    name: r.name,
    email: emails.get(r.candidateId) ?? null,
    location: r.location,
    years: r.experienceYears,
    score: r.score,
    scoreSource: r.scoreSource,
    override: r.override,
    reviewed: r.reviewed,
    decision: r.decision,
    decisionNote: r.decisionNote,
    rationale: r.rationale,
    requirements: r.requirements,
    knockouts: r.knockouts,
    factors: r.factors,
  }));
  const esc = (v: unknown) =>
    `"${String(v ?? "")
      .replace(/"/g, '""')
      .replace(/^[=+\-@]/, "'$&")}"`;
  // One verdict column and one evidence column per requirement and scoring
  // dimension, in the order the role defines them (from the fullest review).
  const columns = (
    rows.reduce<(typeof rows)[number] | null>(
      (m, r) => (!m || r.requirements.length > m.requirements.length ? r : m),
      null,
    )?.requirements ?? []
  ).map((q) => ({ requirement: q.requirement, kind: q.kind, key: q.key }));
  const kindLabel = { must: "Must", nice: "Nice", dimension: "Dimension" } as const;
  const factorKeys = [...new Set(rows.flatMap((r) => r.factors.map((f) => f.key)))];
  const factorLabel = (k: string) =>
    rows.flatMap((r) => r.factors).find((f) => f.key === k)?.label ??
    (
      {
        must: "Must-haves",
        nice: "Nice-to-haves",
        experience: "Experience",
        sector: "Sector",
        location: "Location",
      } as Record<string, string>
    )[k] ??
    k;
  const header = [
    "rank",
    "name",
    "email",
    "location",
    "years",
    "score",
    "score source",
    "AI-checked",
    "decision",
    "decision reason",
    ...factorKeys.map((k) => `${factorLabel(k)} (factor)`),
    "met",
    "partial",
    "missing",
    ...columns.flatMap((c) => [
      `${kindLabel[c.kind]}: ${c.requirement}`,
      `${kindLabel[c.kind]}: ${c.requirement} — evidence`,
    ]),
    "knock-outs",
    "rationale",
  ];
  const lines = [
    header.map(esc).join(","),
    ...rows.map((r) => {
      const find = (c: (typeof columns)[number]) =>
        r.requirements.find((q) =>
          c.key ? q.key === c.key : q.kind === c.kind && q.requirement === c.requirement,
        );
      return [
        r.rank,
        esc(r.name),
        esc(r.email?.endsWith("@no-email.atsiq.local") ? "" : r.email),
        esc(r.location),
        r.years ?? "",
        r.score ?? "",
        esc(
          r.scoreSource === "pipeline"
            ? `pipeline${r.override ? ` (override: ${r.override})` : ""}`
            : "pool ranking",
        ),
        r.reviewed ? "yes" : "no",
        r.decision ?? "",
        esc(r.decision ? r.decisionNote : ""),
        ...factorKeys.map((k) => {
          const f = r.factors.find((x) => x.key === k);
          return f ? Math.round(f.score * 100) : "";
        }),
        r.requirements.filter((q) => q.verdict === "met").length,
        r.requirements.filter((q) => q.verdict === "partial").length,
        r.requirements.filter((q) => q.verdict === "missing").length,
        ...columns.flatMap((c) => {
          const q = find(c);
          return [
            esc(q ? `${q.verdict}${q.strength ? ` (${q.strength})` : ""}` : ""),
            esc(q ? q.evidence.map((e) => e.passage).join(" | ") || q.note : ""),
          ];
        }),
        esc(r.knockouts.map((k) => k.detail).join("; ")),
        esc(r.rationale),
      ].join(",");
    }),
  ];
  return lines.join("\n");
}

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
