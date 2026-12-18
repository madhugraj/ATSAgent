/**
 * Reuse unchanged scores. The same JD and CV scored twice used to come back
 * a few points apart (the model picks the skills, impact and education parts
 * afresh each run): on Manning Global's own JDs and CVs, 24 pairs × 5 runs,
 * the overall score moved 2.5 points on average and up to 6, and the order of
 * a JD's candidates changed for 2 of 8 JDs (scripts/score-drift-files.ts).
 *
 * Every AI score is now kept under a fingerprint of all it depended on. A
 * re-score whose fingerprint matches returns the kept score without calling
 * the model, so "Re-score already scored" with nothing changed gives exactly
 * the same scores and order, and putting weights back restores the old scores
 * exactly. Change anything that feeds the score — JD text or skills, the CV or
 * candidate fields, weights or dimensions, the organisation profile, the
 * model, or SCORER_VERSION — and it is scored afresh.
 *
 * Time also feeds a score (tenure in a current job grows; public profiles
 * change), so a kept score is only reused within its period: the calendar
 * month, or SOCIAL_REUSE_DAYS when social signals are scored.
 */
import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { matchScoreCache, matchScores } from "@db/schema";
import { db } from "../server/db";
import type { CandidateInputShape } from "./matching.server";

/** Stable JSON: object keys sorted at every level, so key order never changes the hash. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value as Record<string, unknown>)
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value ?? null);
}

/** A kept score with social signals is reused for at most this long (the page's social cache TTL). */
export const SOCIAL_REUSE_DAYS = 14;

/** The reuse period a score belongs to: its calendar month, or a social-TTL window. */
export function reusePeriod(includeSocial: boolean, now = new Date()): string {
  if (includeSocial)
    return `social-${Math.floor(now.getTime() / (SOCIAL_REUSE_DAYS * 86_400_000))}`;
  return now.toISOString().slice(0, 7);
}

/**
 * The candidate as it feeds the score: exactly what the scorer model sees
 * (scorerCandidateInput — no name, contact details or graduation years), plus
 * the facts code checks itself (logistics; profile links only when social
 * signals are scored). Signals the page already holds are a cache, not an
 * input. Two CVs that differ only in the candidate's name hash the same.
 */
export async function candidateFingerprintInput(
  candidate: unknown,
  includeSocial: boolean,
): Promise<unknown> {
  if (!candidate || typeof candidate !== "object") return candidate;
  const { scorerCandidateInput, harvestProfileLinks } = await import("./matching.server");
  const c = candidate as CandidateInputShape;
  const harvested = harvestProfileLinks(c.resumeText);
  return {
    scorer: scorerCandidateInput(c),
    logistics: {
      noticePeriodDays: c.noticePeriodDays ?? null,
      currentCtc: c.currentCtc ?? null,
      expectedCtc: c.expectedCtc ?? null,
      location: c.location ?? null,
      preferredLocations: c.preferredLocations ?? null,
      willingToRelocate: c.willingToRelocate ?? null,
      workAuthorization: c.workAuthorization ?? null,
    },
    ...(includeSocial
      ? {
          links: {
            githubUrl: c.githubUrl || harvested.githubUrl,
            linkedinUrl: c.linkedinUrl || harvested.linkedinUrl,
            websiteUrl: c.websiteUrl || harvested.websiteUrl,
            xUrl: c.xUrl || harvested.xUrl,
          },
        }
      : {}),
  };
}

/** Everything a score depends on, other than the organisation's own settings read here. */
export type ScoreInputs = {
  jd: unknown;
  candidate: unknown;
  weights: unknown;
  customDimensions: unknown;
  includeSocial: boolean;
};

/** The fingerprint of one score: inputs + model + organisation context + scorer version. */
export async function scoreFingerprint(orgId: string, inputs: ScoreInputs): Promise<string> {
  const [{ resolveAiConfig }, { orgContextFor }, { SCORER_VERSION }] = await Promise.all([
    import("./ai-gateway.server"),
    import("./org-context.server"),
    import("./matching.server"),
  ]);
  const [cfg, context] = await Promise.all([
    resolveAiConfig(orgId),
    orgContextFor({ orgId, audience: "internal", purpose: "scoring" }),
  ]);
  return createHash("sha256")
    .update(
      canonicalJson({
        scorer: SCORER_VERSION,
        model: `${cfg.provider}:${cfg.model}`,
        organisation: context.blocks,
        period: reusePeriod(inputs.includeSocial),
        ...inputs,
        candidate: await candidateFingerprintInput(inputs.candidate, inputs.includeSocial),
      }),
    )
    .digest("hex");
}

export type Reused<T> = {
  value: T;
  /** True when the kept score was returned and the model was not called. */
  reused: boolean;
  /**
   * True when the application's latest saved score (match_scores) came from
   * these same inputs, so there is nothing new to save. Read from the saved
   * score itself: a save that never happened, or a newer score from another
   * path, makes this false and the page saves again.
   */
  current: boolean;
  /** The inputs' fingerprint; the page saves it with the score (persistMatchResult). */
  fingerprint: string;
};

/**
 * Return the kept score for these inputs, or run `score` and keep its result.
 * Call inside the application's scoring claim (withScoringClaim) so two runs
 * never race on the same fingerprint.
 */
export async function withScoreReuse<T>(
  orgId: string,
  applicationId: string,
  inputs: ScoreInputs,
  score: () => Promise<T>,
): Promise<Reused<T>> {
  const fingerprint = await scoreFingerprint(orgId, inputs);
  const [kept] = await db
    .select({ result: matchScoreCache.result })
    .from(matchScoreCache)
    .where(
      and(
        eq(matchScoreCache.orgId, orgId),
        eq(matchScoreCache.applicationId, applicationId),
        eq(matchScoreCache.inputHash, fingerprint),
      ),
    )
    .limit(1);
  if (kept) {
    const [onRecord] = await db
      .select({ inputHash: matchScores.inputHash })
      .from(matchScores)
      .where(and(eq(matchScores.orgId, orgId), eq(matchScores.applicationId, applicationId)))
      .orderBy(desc(matchScores.computedAt))
      .limit(1);
    return {
      value: kept.result as T,
      reused: true,
      current: onRecord?.inputHash === fingerprint,
      fingerprint,
    };
  }
  const value = await score();
  await db
    .insert(matchScoreCache)
    .values({ orgId, applicationId, inputHash: fingerprint, result: value as never })
    .onConflictDoUpdate({
      target: [matchScoreCache.orgId, matchScoreCache.applicationId, matchScoreCache.inputHash],
      set: { result: value as never },
    });
  return { value, reused: false, current: false, fingerprint };
}
