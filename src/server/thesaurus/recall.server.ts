/**
 * Thesaurus recall test (docs/org-glossary-plan.md §9) — the release gate.
 *
 * Measures, for one organisation, with no AI calls:
 *  1. Fixed searches: CVs each term finds through the shared lookup (the path
 *     the copilot and the Talent pool use) and through the matching keyword
 *     pass. The two must agree, and neither may drop.
 *  2. Pairs: a term and its other form ("JavaScript" / "JS") find the same CVs.
 *  3. Matching recall: of CVs the AI review already rated good (≥ 60), the share
 *     the keyword pass sends for review — must not drop.
 *  4. Cost: CVs sent for review per good CV found — must not rise more than 10%.
 *  5. Noise: names screened out as employers, universities etc. that are still
 *     searchable without a requirement naming them — must be zero.
 *
 * The baseline holds terms and counts only, never CV text, and is kept outside
 * the repository (it describes a tenant's pool).
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";

import {
  candidates,
  jdRequirementProfiles,
  profileMatchRuns,
  profileMatchScores,
  requisitions,
} from "@db/schema";
import { db } from "../db";
import { expandKeyword, keywordSql, resolveText, rowsOf } from "./thesaurus.server";

export type RecallSearch = { term: string; search: number; matching: number };
export type RecallPair = { a: string; b: string; overlap: number };
export type RecallReport = {
  searches: RecallSearch[];
  pairs: RecallPair[];
  matching: { good: number; found: number; queue: number };
  noise: number;
};
export type RecallBaseline = {
  terms: string[];
  pairs: [string, string][];
  report: RecallReport;
};

/** Allowed slack: CV merges and deletions move counts a little. */
export const RECALL_SLACK = {
  /** A fixed search may lose this share of its CVs. */
  searchDrop: 0.02,
  /** Search and matching may differ by this share (matching also reads CV skills). */
  pathGap: 0.05,
  /** Pair overlap may fall this many points. */
  overlapPoints: 2,
  /** Matching recall may fall this many points. */
  recallPoints: 1,
  /** Reviews per good CV found may rise this share. */
  costRise: 0.1,
};

const pct = (n: number, d: number) => (d ? (100 * n) / d : 100);

/** Every way the current report falls short of the baseline (empty = pass). */
export function compareRecall(base: RecallReport, now: RecallReport): string[] {
  const fail: string[] = [];
  for (const b of base.searches) {
    const n = now.searches.find((s) => s.term === b.term);
    if (!n) {
      fail.push(`${b.term}: not measured`);
      continue;
    }
    if (n.search < b.search * (1 - RECALL_SLACK.searchDrop))
      fail.push(`${b.term}: search finds ${n.search} CVs, was ${b.search}`);
    if (n.matching < b.matching * (1 - RECALL_SLACK.searchDrop))
      fail.push(`${b.term}: matching finds ${n.matching} CVs, was ${b.matching}`);
  }
  for (const n of now.searches) {
    const hi = Math.max(n.search, n.matching);
    if (hi && Math.abs(n.search - n.matching) > hi * RECALL_SLACK.pathGap)
      fail.push(`${n.term}: search finds ${n.search} but matching ${n.matching}`);
  }
  for (const b of base.pairs) {
    const n = now.pairs.find((p) => p.a === b.a && p.b === b.b);
    if (n && n.overlap < b.overlap - RECALL_SLACK.overlapPoints)
      fail.push(`${b.a} / ${b.b}: overlap ${n.overlap}%, was ${b.overlap}%`);
  }
  const bm = base.matching;
  const nm = now.matching;
  const bRecall = pct(bm.found, bm.good);
  const nRecall = pct(nm.found, nm.good);
  if (nRecall < bRecall - RECALL_SLACK.recallPoints)
    fail.push(`matching recall ${nRecall.toFixed(1)}%, was ${bRecall.toFixed(1)}%`);
  const bCost = bm.found ? bm.queue / bm.found : 0;
  const nCost = nm.found ? nm.queue / nm.found : 0;
  if (bCost && nCost > bCost * (1 + RECALL_SLACK.costRise))
    fail.push(`reviews per good CV ${nCost.toFixed(2)}, was ${bCost.toFixed(2)}`);
  if (now.noise > 0) fail.push(`${now.noise} screened-out names are still searchable`);
  return fail;
}

async function searchIds(orgId: string, term: string): Promise<Set<string>> {
  const k = await expandKeyword(orgId, term);
  const rows = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(and(eq(candidates.orgId, orgId), isNull(candidates.mergedIntoId), keywordSql(k)));
  return new Set(rows.map((r) => r.id));
}

/** Measure the organisation now. */
export async function measureRecall(
  orgId: string,
  terms: string[],
  pairs: [string, string][],
): Promise<RecallReport> {
  const pm = await import("../candidates/profile-match.server");
  const weights = pm.normaliseWeights();
  const profile = { title: "", mustHave: ["x"], niceToHave: [], location: {}, sector: "" };

  // The matching pass reads the requisition's pool; the whole pool is the
  // organisation's CVs, so any requisition's pool works for fixed searches.
  const [anyReq] = await db
    .select({ id: requisitions.id })
    .from(requisitions)
    .where(eq(requisitions.orgId, orgId))
    .limit(1);
  const pool = anyReq ? await pm.loadPool(orgId, anyReq.id) : [];

  const searches: RecallSearch[] = [];
  for (const term of terms) {
    const search = (await searchIds(orgId, term)).size;
    const r = await resolveText(orgId, term);
    const exp = [
      {
        requirement: "x",
        kind: "must" as const,
        terms: r?.terms ?? [term.toLowerCase()],
        exact: r?.exact ?? [],
        byLang: r?.byLang ?? {},
        // the concept too, so matching reads the index exactly as search does
        ...(r?.concepts ? { concepts: r.concepts } : {}),
      },
    ];
    // Words only: a competency read from the work is the meaning layer, not
    // the lookup the two paths must agree on.
    const matching = pool.filter((c) => {
      const h = pm.coarseScore(c, profile as never, exp, weights, []).requirementHits[0]!;
      return h.score > 0 && !h.derived;
    }).length;
    searches.push({ term, search, matching });
  }

  const pairOut: RecallPair[] = [];
  for (const [a, b] of pairs) {
    const A = await searchIds(orgId, a);
    const B = await searchIds(orgId, b);
    const inter = [...A].filter((x) => B.has(x)).length;
    const uni = new Set([...A, ...B]).size;
    pairOut.push({ a, b, overlap: Math.round(pct(inter, uni)) });
  }

  // Matching recall over every requisition with a run and AI-judged scores.
  const matching = { good: 0, found: 0, queue: 0 };
  const runs = await db
    .select({
      requisitionId: profileMatchRuns.requisitionId,
      expansions: profileMatchRuns.expansions,
    })
    .from(profileMatchRuns)
    .where(eq(profileMatchRuns.orgId, orgId));
  for (const run of runs) {
    const [rq] = await db
      .select()
      .from(requisitions)
      .where(and(eq(requisitions.orgId, orgId), eq(requisitions.id, run.requisitionId)));
    const [prof] = await db
      .select({ p: jdRequirementProfiles.profile })
      .from(jdRequirementProfiles)
      .where(
        and(
          eq(jdRequirementProfiles.orgId, orgId),
          eq(jdRequirementProfiles.requisitionId, run.requisitionId),
        ),
      )
      .orderBy(desc(jdRequirementProfiles.createdAt))
      .limit(1);
    if (!rq || !prof || !run.expansions.length) continue;
    const { weights: w } = pm.weightsFromRequisition({
      skills: rq.weightSkills,
      experience: rq.weightExperience,
      career: rq.weightCareer,
      impact: rq.weightImpact,
      education: rq.weightEducation,
      social: rq.weightSocial,
      custom: rq.customWeights ?? [],
    });
    const judged = await db
      .select({ id: profileMatchScores.candidateId, o: profileMatchScores.overallScore })
      .from(profileMatchScores)
      .where(
        and(
          eq(profileMatchScores.orgId, orgId),
          eq(profileMatchScores.requisitionId, rq.id),
          eq(profileMatchScores.reviewStage, "judged"),
        ),
      );
    const good = new Set(judged.filter((j) => (j.o ?? 0) >= 60).map((j) => j.id));
    if (!good.size) continue;
    const reqPool = await pm.loadPool(orgId, rq.id);
    const exp = await pm.withThesaurus(orgId, rq.id, prof.p.title, run.expansions);
    const ranked = reqPool
      .map((c) => ({ c, r: pm.coarseScore(c, prof.p, exp, w, []) }))
      .sort((a, b) => b.r.score - a.r.score);
    const queue = new Set(
      ranked.filter(({ r }, i) => i < pm.DEFAULT_TOP_K || pm.isLikelyMatch(r)).map(({ c }) => c.id),
    );
    matching.good += good.size;
    matching.found += [...good].filter((id) => queue.has(id)).length;
    matching.queue += queue.size;
  }

  const [noise] = rowsOf<{ n: number }>(
    await db.execute(sql`
    select count(*)::int as n from thesaurus_labels l
    join thesaurus_concepts c on c.id = l.concept_id
    where c.org_id = ${orgId}::uuid and l.org_id = ${orgId}::uuid and c.kind = 'organisation'
      and l.trust in ('evidence', 'approved') and l.source <> 'person' and l.decided_by is null
      and not exists (select 1 from requirement_concepts r where r.concept_id = c.id and r.org_id = ${orgId}::uuid)
  `),
  );

  return { searches, pairs: pairOut, matching, noise: noise?.n ?? 0 };
}
