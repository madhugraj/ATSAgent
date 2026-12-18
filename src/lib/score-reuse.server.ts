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
 */
import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { matchScoreCache } from "@db/schema";
import { db } from "../server/db";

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
        ...inputs,
      }),
    )
    .digest("hex");
}

export type Reused<T> = {
  value: T;
  /** True when the kept score was returned and the model was not called. */
  reused: boolean;
  /** True when it is also the score the application already shows (nothing to save). */
  current: boolean;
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
  const hash = await scoreFingerprint(orgId, inputs);
  const mine = and(
    eq(matchScoreCache.orgId, orgId),
    eq(matchScoreCache.applicationId, applicationId),
  );
  const [latest] = await db
    .select({ hash: matchScoreCache.inputHash })
    .from(matchScoreCache)
    .where(mine)
    .orderBy(desc(matchScoreCache.lastUsedAt))
    .limit(1);
  const [kept] = await db
    .select({ id: matchScoreCache.id, result: matchScoreCache.result })
    .from(matchScoreCache)
    .where(and(mine, eq(matchScoreCache.inputHash, hash)))
    .limit(1);
  if (kept) {
    await db
      .update(matchScoreCache)
      .set({ lastUsedAt: sql`now()` })
      .where(and(eq(matchScoreCache.id, kept.id), eq(matchScoreCache.orgId, orgId)));
    return { value: kept.result as T, reused: true, current: latest?.hash === hash };
  }
  const value = await score();
  await db
    .insert(matchScoreCache)
    .values({ orgId, applicationId, inputHash: hash, result: value as never })
    .onConflictDoUpdate({
      target: [matchScoreCache.orgId, matchScoreCache.applicationId, matchScoreCache.inputHash],
      set: { result: value as never, lastUsedAt: sql`now()` },
    });
  return { value, reused: false, current: false };
}
