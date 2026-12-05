/**
 * Ranked shortlists (plan rows 9–10, C2): requisitions ranked by profile
 * matching, each candidate's score breakdown, per-requirement verdicts with the
 * CV passages behind them, knock-outs and rationale; a recruiter shortlists or
 * rejects. Decisions are recorded (audited, and as training feedback when the
 * organisation consented) — they never contact anyone. Org-scoped throughout.
 */
import { createServerFn } from "@tanstack/react-start";
import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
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
import { PROBABLE_FIT, STRONG_FIT } from "../server/candidates/profile-match.server";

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
  /** Reviewed, overall STRONG_FIT or more. */
  strong: number;
  /** Reviewed, overall PROBABLE_FIT or more (includes strong). */
  probable: number;
  /** Probable people already in the role's pipeline. */
  probableInPipeline: number;
  shortlisted: number;
  /** Best reviewed overall score. */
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
  best: null,
};

export async function matchFunnels(
  orgId: string,
  requisitionIds: string[],
): Promise<Map<string, MatchFunnel>> {
  if (!requisitionIds.length) return new Map();
  const judged = sql`${profileMatchScores.reviewStage} = 'judged'`;
  const rows = await db
    .select({
      requisitionId: profileMatchScores.requisitionId,
      scanned: sql<number>`max(${profileMatchRuns.poolSize})::int`,
      keyword: sql<number>`count(*) filter (where ${profileMatchScores.likelyMatch})::int`,
      checked: sql<number>`count(*) filter (where ${judged})::int`,
      waiting: sql<number>`count(*) filter (where not ${judged} and (${profileMatchScores.likelyMatch} or ${profileMatchScores.coarseRank} <= ${profileMatchRuns.reviewReach}))::int`,
      strong: sql<number>`count(*) filter (where ${judged} and ${profileMatchScores.overallScore} >= ${STRONG_FIT})::int`,
      probable: sql<number>`count(*) filter (where ${judged} and ${profileMatchScores.overallScore} >= ${PROBABLE_FIT})::int`,
      probableInPipeline: sql<number>`count(*) filter (where ${judged} and ${profileMatchScores.overallScore} >= ${PROBABLE_FIT} and exists (
        select 1 from applications a where a.org_id = ${orgId}
          and a.requisition_id = ${profileMatchScores.requisitionId}
          and a.candidate_id = ${profileMatchScores.candidateId}))::int`,
      shortlisted: sql<number>`count(*) filter (where ${profileMatchScores.decision} = 'shortlisted')::int`,
      best: sql<number | null>`max(${profileMatchScores.overallScore}) filter (where ${judged})`,
    })
    .from(profileMatchScores)
    .innerJoin(
      profileMatchRuns,
      eq(profileMatchRuns.requisitionId, profileMatchScores.requisitionId),
    )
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
      .from(profileMatchRuns)
      .innerJoin(requisitions, eq(requisitions.id, profileMatchRuns.requisitionId))
      .where(and(eq(profileMatchRuns.orgId, context.orgId), eq(requisitions.orgId, context.orgId)))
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
      runStatus: r.runStatus,
      weightsStale: weightsStale({ status: r.runStatus, weightsStamp: r.weightsStamp }, r),
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      funnel: funnels.get(r.id) ?? { ...EMPTY_FUNNEL, scanned: r.pool },
    }));
  });

export type ShortlistRow = {
  candidateId: string;
  name: string;
  location: string | null;
  experienceYears: number;
  currentRole: string | null;
  rank: number;
  score: number;
  reviewed: boolean;
  factors: MatchFactor[];
  requirements: MatchRequirement[];
  knockouts: MatchKnockout[];
  rationale: string | null;
  decision: "shortlisted" | "rejected" | null;
  decisionNote: string | null;
};

/**
 * One requisition's ranked shortlist, org-scoped. Shared by the shortlist page
 * and the intake agent's read-only get_ranked_shortlist tool. The caller has
 * already checked the requisition belongs to the organisation.
 */
export async function loadShortlist(
  orgId: string,
  requisitionId: string,
  filter: "all" | "shortlisted" | "rejected" | "open" = "all",
  limit = 100,
  /** Only AI-reviewed people scoring at least this (the matching page's pool). */
  minScore?: number,
) {
  const [req] = await db
    .select({
      id: requisitions.id,
      title: requisitions.title,
      code: requisitions.code,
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
  const where = [
    eq(profileMatchScores.orgId, orgId),
    eq(profileMatchScores.requisitionId, requisitionId),
  ];
  if (filter === "shortlisted") where.push(eq(profileMatchScores.decision, "shortlisted"));
  if (filter === "rejected") where.push(eq(profileMatchScores.decision, "rejected"));
  if (filter === "open") where.push(sql`${profileMatchScores.decision} is null`);
  if (minScore != null)
    where.push(
      sql`${profileMatchScores.reviewStage} = 'judged' and ${profileMatchScores.overallScore} >= ${minScore}`,
    );
  const rows = await db
    .select({
      s: profileMatchScores,
      name: candidates.fullName,
      location: candidates.location,
      experienceYears: candidates.experienceYears,
      currentEmployer: candidates.currentEmployer,
    })
    .from(profileMatchScores)
    .innerJoin(candidates, eq(candidates.id, profileMatchScores.candidateId))
    .where(and(...where, eq(candidates.orgId, orgId)))
    .orderBy(
      sql`${profileMatchScores.overallScore} desc nulls last`,
      asc(profileMatchScores.coarseRank),
    )
    .limit(limit);
  const out: ShortlistRow[] = rows.map((r, i) => ({
    candidateId: r.s.candidateId,
    name: r.name,
    location: r.location,
    experienceYears: Number(r.experienceYears) || 0,
    currentRole: r.currentEmployer,
    rank: i + 1,
    score: r.s.overallScore ?? Math.round(Number(r.s.coarseScore) * 100),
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

export const getShortlistFn = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.shortlist")])
  .validator((d: unknown) =>
    z
      .object({
        requisitionId: z.string().uuid(),
        filter: z.enum(["all", "shortlisted", "rejected", "open"]).default("all"),
        limit: z.number().int().min(10).max(5000).default(100),
        minScore: z.number().int().min(0).max(100).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { assertRequisitionInOrg } = await import("../server/guards");
    await assertRequisitionInOrg(data.requisitionId, context.orgId);
    return loadShortlist(context.orgId, data.requisitionId, data.filter, data.limit, data.minScore);
  });

export const decideShortlistFn = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.shortlist")])
  .validator((d: unknown) =>
    z
      .object({
        requisitionId: z.string().uuid(),
        candidateId: z.string().uuid(),
        decision: z.enum(["shortlisted", "rejected", "clear"]),
        note: z.string().max(1000).nullish(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertRole(context.userId, context.orgId, RECRUITER_SIDE);
    const { assertRequisitionInOrg } = await import("../server/guards");
    await assertRequisitionInOrg(data.requisitionId, context.orgId);
    const decision = data.decision === "clear" ? null : data.decision;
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
      detail: { candidateId: data.candidateId, score: row.overallScore },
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
  });

export const rerankFn = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.shortlist")])
  .validator((d: unknown) => z.object({ requisitionId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertRole(context.userId, context.orgId, RECRUITER_SIDE);
    const { assertRequisitionInOrg } = await import("../server/guards");
    await assertRequisitionInOrg(data.requisitionId, context.orgId);
    const { requestRequisitionMatch } = await import("../server/candidates/profile-match.server");
    await requestRequisitionMatch(context.orgId, data.requisitionId);
    return { ok: true as const };
  });

/** CSV of the ranked list with decisions, for sharing outside the app. */
export const shortlistCsvFn = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.shortlist")])
  .validator((d: unknown) => z.object({ requisitionId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { assertRequisitionInOrg } = await import("../server/guards");
    await assertRequisitionInOrg(data.requisitionId, context.orgId);
    const rows = await db
      .select({
        name: candidates.fullName,
        email: candidates.email,
        location: candidates.location,
        years: candidates.experienceYears,
        score: profileMatchScores.overallScore,
        coarse: profileMatchScores.coarseScore,
        decision: profileMatchScores.decision,
        rationale: profileMatchScores.rationale,
        requirements: profileMatchScores.requirements,
        knockouts: profileMatchScores.knockouts,
        factors: profileMatchScores.factors,
      })
      .from(profileMatchScores)
      .innerJoin(candidates, eq(candidates.id, profileMatchScores.candidateId))
      .where(
        and(
          eq(profileMatchScores.orgId, context.orgId),
          eq(profileMatchScores.requisitionId, data.requisitionId),
          eq(candidates.orgId, context.orgId),
          isNotNull(profileMatchScores.overallScore),
        ),
      )
      .orderBy(sql`${profileMatchScores.overallScore} desc`);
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
      "decision",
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
      ...rows.map((r, i) => {
        const find = (c: (typeof columns)[number]) =>
          r.requirements.find((q) =>
            c.key ? q.key === c.key : q.kind === c.kind && q.requirement === c.requirement,
          );
        return [
          i + 1,
          esc(r.name),
          esc(r.email?.endsWith("@no-email.atsiq.local") ? "" : r.email),
          esc(r.location),
          r.years ?? "",
          r.score ?? "",
          r.decision ?? "",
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
    const { writeAudit } = await import("../server/audit");
    void writeAudit({
      actor: context.memberEmail,
      actorUserId: context.userId,
      orgId: context.orgId,
      action: "shortlist.exported",
      entityType: "requisition",
      entityId: data.requisitionId,
    });
    return { csv: lines.join("\n") };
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
