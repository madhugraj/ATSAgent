/**
 * One scored candidate as it is saved (match_scores + fresh social signals).
 * Shared by the single-score save the page calls (persistMatchResult) and the
 * bulk run that saves each row on the server itself (matchPipeline), so both
 * map a result onto the same columns. Pure: safe in the browser bundle.
 */
import { z } from "zod";

import type { MatchWire } from "./matching.server";

export const PersistInput = z.object({
  applicationId: z.string().uuid(),
  /** Fingerprint of the inputs the score came from (matchJdToCv / matchPipeline). */
  inputHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullish(),
  /** Caller decides: the AI said "select" (the server re-checks stage and recommendation). */
  autoShortlist: z.boolean().default(false),
  /** Fresh social signals to persist — omitted when they were served from cache. */
  socialSignals: z
    .array(
      z.object({
        provider: z.string(),
        profileUrl: z.string().nullish(),
        handle: z.string().nullish(),
        score: z.number(),
        signals: z.record(z.string(), z.unknown()),
        rationale: z.string().nullish(),
        status: z.string(),
      }),
    )
    .nullish(),
  score: z.object({
    skillsScore: z.number(),
    experienceScore: z.number(),
    careerScore: z.number(),
    impactScore: z.number(),
    innovationScore: z.number(),
    educationScore: z.number(),
    socialScore: z.number(),
    overallScore: z.number(),
    weights: z.record(z.string(), z.number()),
    customScores: z
      .array(z.object({ key: z.string(), score: z.number(), evidence: z.string() }))
      .nullish(),
    matchedSkills: z.array(z.string()),
    missingSkills: z.array(z.string()),
    rationale: z.string().nullish(),
    riskFlags: z.array(z.string()),
    recommendation: z.enum(["select", "reject", "hold"]).nullish(),
    careerMetrics: z.unknown(),
    careerFlags: z.array(z.string()),
    logisticsFlags: z.array(z.string()),
    impactHighlights: z.array(z.string()),
    innovationSignals: z.array(z.string()),
  }),
});

export type PersistData = z.input<typeof PersistInput>;

/** Map a scored result onto the match_scores columns the save writes. */
export function scoreInput(result: MatchWire): PersistData["score"] {
  return {
    skillsScore: result.skills_score,
    experienceScore: result.experience_score,
    careerScore: result.career_score,
    impactScore: result.impact_score,
    innovationScore: result.innovation_score,
    educationScore: result.education_score,
    socialScore: result.social_score,
    overallScore: result.overall_score,
    weights: result.weights,
    matchedSkills: result.matched_skills,
    missingSkills: result.missing_skills,
    rationale: result.rationale,
    riskFlags: result.risk_flags,
    customScores: result.custom_scores,
    recommendation: result.recommendation,
    careerMetrics: result.career.metrics,
    careerFlags: result.career.assessment.flags,
    logisticsFlags: [...(result.logistics?.flags ?? []), ...(result.logistics?.blockers ?? [])],
    impactHighlights: result.impact.highlights,
    innovationSignals: result.impact.innovation_signals,
  };
}

/** Fresh social signals from a result, in the shape the upsert expects. */
export function socialInput(result: MatchWire): NonNullable<PersistData["socialSignals"]> {
  return result.social.signals.map((s) => ({
    provider: s.provider,
    profileUrl: s.profile_url,
    handle: s.handle,
    score: s.score,
    signals: s.signals as Record<string, unknown>,
    rationale: s.rationale,
    status: s.status,
  }));
}

/** The whole save for one result: the page's single score and the server's bulk run use this. */
export function persistDataFor(
  applicationId: string,
  result: MatchWire,
  inputHash: string | null,
  opts: { freshSocialOnly: boolean },
): PersistData {
  return {
    applicationId,
    inputHash,
    autoShortlist: result.recommendation === "select",
    socialSignals: opts.freshSocialOnly && result.social.cached ? undefined : socialInput(result),
    score: scoreInput(result),
  };
}
