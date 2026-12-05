/**
 * Glossary recall gate (docs/org-glossary-plan.md §8). For every ranked role of
 * one organisation, measure how well the keyword pass surfaces the CVs the AI
 * review rated good — before and after the glossary — and learn from misses.
 *
 *   ORG_NAME="…" [APPROVE_LEARNED=1] bun --env-file=.env.local scripts/evals/glossary-recall.ts
 *
 * Ground truth: AI-reviewed CVs scoring ≥ 60 (probable). Reports counts only.
 * Writes to the database: glossary forms (expansion, translations, learned).
 */
import { and, desc, eq } from "drizzle-orm";

import {
  glossaryForms,
  jdRequirementProfiles,
  organizations,
  profileMatchRuns,
  profileMatchScores,
  requisitions,
} from "@db/schema";
import { db } from "../../src/server/db";
import * as pm from "../../src/server/candidates/profile-match.server";
import * as g from "../../src/server/glossary/glossary.server";

const GOOD = 60;
const TOP_K = pm.DEFAULT_TOP_K;
const orgName = process.env["ORG_NAME"];
if (!orgName) throw new Error("Set ORG_NAME");
const [org] = await db.select().from(organizations).where(eq(organizations.name, orgName));
if (!org) throw new Error("Organisation not found");

type Metrics = {
  goods: number;
  foundEarly: number;
  medianRank: number;
  otherLangGoods: number;
  otherLangEarly: number;
  likely: number;
  likelyJudged: number;
  likelyGood: number;
};

function measure(
  pool: pm.PoolCandidate[],
  prof: Parameters<typeof pm.coarseScore>[1],
  expansions: pm.Expansion[],
  weights: Parameters<typeof pm.coarseScore>[3],
  good: Map<string, number>,
  home: string,
): { m: Metrics; rank: Map<string, number>; likely: Set<string> } {
  const ranked = pool
    .map((c) => ({ c, r: pm.coarseScore(c, prof, expansions, weights, []) }))
    .sort((a, b) => b.r.score - a.r.score);
  const rank = new Map(ranked.map(({ c }, i) => [c.id, i]));
  const likely = new Set(ranked.filter(({ r }) => pm.isLikelyMatch(r)).map(({ c }) => c.id));
  const early = (id: string) => (rank.get(id) ?? 1e9) < TOP_K || likely.has(id);
  const goods = [...good.keys()].filter((id) => rank.has(id));
  const lang = new Map(pool.map((c) => [c.id, c.cvLanguage]));
  const other = goods.filter((id) => lang.get(id) && lang.get(id) !== home);
  const ranks = goods.map((id) => rank.get(id)!).sort((a, b) => a - b);
  const judgedLikely = [...likely].filter((id) => judgedAny.has(id));
  return {
    m: {
      goods: goods.length,
      foundEarly: goods.filter(early).length,
      medianRank: ranks.length ? ranks[Math.floor(ranks.length / 2)]! + 1 : 0,
      otherLangGoods: other.length,
      otherLangEarly: other.filter(early).length,
      likely: likely.size,
      likelyJudged: judgedLikely.length,
      likelyGood: judgedLikely.filter((id) => good.has(id)).length,
    },
    rank,
    likely,
  };
}
let judgedAny = new Set<string>();

const runs = await db.select().from(profileMatchRuns).where(eq(profileMatchRuns.orgId, org.id));
const report: Record<string, unknown>[] = [];
let learnedTotal = 0;
for (const run of runs) {
  const [rq] = await db.select().from(requisitions).where(eq(requisitions.id, run.requisitionId));
  const [prof] = await db
    .select({ p: jdRequirementProfiles.profile })
    .from(jdRequirementProfiles)
    .where(
      and(eq(jdRequirementProfiles.orgId, org.id), eq(jdRequirementProfiles.requisitionId, rq!.id)),
    )
    .orderBy(desc(jdRequirementProfiles.createdAt))
    .limit(1);
  if (!rq || !prof || !run.expansions.length) continue;
  const { weights } = pm.weightsFromRequisition({
    skills: rq.weightSkills,
    experience: rq.weightExperience,
    career: rq.weightCareer,
    impact: rq.weightImpact,
    education: rq.weightEducation,
    social: rq.weightSocial,
    custom: rq.customWeights ?? [],
  });
  const pool = await pm.loadPool(org.id, rq.id);
  const home = pm.homeLanguage(pool);
  const judged = await db
    .select({
      id: profileMatchScores.candidateId,
      overall: profileMatchScores.overallScore,
      requirements: profileMatchScores.requirements,
    })
    .from(profileMatchScores)
    .where(
      and(
        eq(profileMatchScores.orgId, org.id),
        eq(profileMatchScores.requisitionId, rq.id),
        eq(profileMatchScores.reviewStage, "judged"),
      ),
    );
  judgedAny = new Set(judged.map((j) => j.id));
  const good = new Map(
    judged.filter((j) => (j.overall ?? 0) >= GOOD).map((j) => [j.id, j.overall!]),
  );

  // Before: the role's own AI expansion only (today's behaviour).
  const before = measure(pool, prof.p, run.expansions, weights, good, home);

  // Learn from misses: rated ≥ 75 but ranked outside the early reach.
  const misses = judged.filter(
    (j) =>
      (j.overall ?? 0) >= pm.STRONG_FIT &&
      !((before.rank.get(j.id) ?? 1e9) < TOP_K || before.likely.has(j.id)),
  );
  const known = new Map(run.expansions.map((e) => [e.requirement, e.terms]));
  const lang = new Map(pool.map((c) => [c.id, c.cvLanguage ?? null]));
  let learned = 0;
  for (const j of misses.slice(0, 20)) {
    const met = j.requirements
      .filter((q) => (q.kind === "must" || q.kind === "nice") && q.verdict === "met")
      .map((q) => ({ requirement: q.requirement, passages: q.evidence.map((e) => e.passage) }));
    learned += await g.learnFromMiss(org.id, lang.get(j.id) ?? null, met, known);
  }
  learnedTotal += learned;

  // After (1): expansion + glossary — saved forms and translations for the pool's languages.
  const merged1 = await pm.withGlossary(org.id, prof.p.title, run.expansions);
  const afterGlossary = measure(pool, prof.p, merged1, weights, good, home);
  // After (2): a person approves the learned terms (simulated here).
  if (process.env["APPROVE_LEARNED"] === "1")
    await db
      .update(glossaryForms)
      .set({ status: "approved" })
      .where(and(eq(glossaryForms.orgId, org.id), eq(glossaryForms.source, "learned_miss")));
  const merged = await pm.withGlossary(org.id, prof.p.title, run.expansions);
  const after = measure(pool, prof.p, merged, weights, good, home);
  const safety = pool.filter((c) => {
    const r = pm.coarseScore(c, prof.p, merged, weights, []);
    return (
      pm.otherLanguageSignal(c, r, home) &&
      !after.likely.has(c.id) &&
      (after.rank.get(c.id) ?? 0) >= TOP_K
    );
  }).length;
  report.push({
    role: rq.code,
    goods: before.m.goods,
    misses: misses.length,
    learnedForms: learned,
    before: before.m,
    afterGlossary: afterGlossary.m,
    afterLearned: after.m,
    safetyNetExtraReviews: safety,
    termsPerReq: {
      before: Math.round(
        run.expansions.reduce((s, e) => s + e.terms.length, 0) / run.expansions.length,
      ),
      after: Math.round(merged.reduce((s, e) => s + e.terms.length, 0) / merged.length),
    },
  });
}
console.log(JSON.stringify({ org: "redacted", learnedTotal, roles: report }));
process.exit(0);
