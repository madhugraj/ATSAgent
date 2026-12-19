/**
 * Profile-based matching (plan row 8, C1; docs/candidate-identification/track-a-design.md §4).
 *
 * Two passes per requisition, against the consolidated evidence profile:
 *
 * 1. Evidence pass over the whole eligible pool (no AI per candidate): each
 *    requirement is expanded once into the terms CVs use (cached per
 *    requisition), then every candidate's claims are searched — a hit inside a
 *    demonstrated claim counts more than a listed one, a bare CV-text hit least.
 *    Experience band, location and sector add their factors.
 * 2. Requirement review, so a good candidate is never dropped by a fixed
 *    cut-off: every keyword match (evidence for at least half the must-haves,
 *    LIKELY) plus everyone down to the review reach. The reach starts at the
 *    top K (tenant setting) and grows by REVIEW_BATCH while the last stretch
 *    reviewed still held a strong fit (STRONG_FIT) — the AI's own verdicts,
 *    not keywords, decide where to stop. At most REVIEW_BATCH reviews per run;
 *    the run stays queued until nothing is left. One gateway call per
 *    candidate judges each requirement met / partial / missing and must cite
 *    the candidate's own claim ids as evidence. Citations are verified in code;
 *    the overall score is computed in code from the verdicts and the
 *    requisition's weights, never taken from the model.
 *
 * Weights are the requisition's own (the same split the requisition page and the
 * requisition agent set): skills scores the JD's must-haves and nice-to-haves,
 * experience the years band, and career, impact, education and every custom
 * dimension are judged met / partial / missing with cited claims. A weight of 0
 * switches a dimension off; social has no evidence here and is redistributed.
 *
 * Scores are display and ranking only: nothing here moves a candidate, rejects
 * anyone or contacts anyone. Recruiters decide on the shortlist page.
 */
import { yearBandLabel } from "@/lib/year-band";
import { createHash } from "node:crypto";
import { type CandidateFacts, factRule, factsFor, meetsRule } from "./cv-facts.server";

import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import {
  aiUsageEvents,
  applications,
  candidateClaims,
  candidateCvVersions,
  candidates,
  jdRequirementProfiles,
  jobDescriptions,
  profileMatchRuns,
  profileMatchScores,
  requisitions,
  type MatchEvidenceRef,
  type MatchFactor,
  type MatchKnockout,
  type MatchRequirement,
} from "@db/schema";
import { cefrRank, type RequirementProfile } from "@/lib/jd-requirements";
import { exactHit, normTerm, termHit } from "@/lib/term-norm";
import { db } from "../db";
import { log } from "../log";

export type FactorKey = "must" | "nice" | "experience" | "sector" | "location";
/** Weight per factor or dimension key; normalised to sum to 1. */
export type Weights = Record<string, number>;
/** A scoring dimension judged with cited evidence (built-in or the organisation's own). */
export type Dimension = { key: string; label: string; hint: string; weight: number };

/** Built-in judged dimensions: the same names as the requisition's weights. */
export const BUILTIN_DIMENSIONS = {
  career: {
    label: "Career progression",
    hint: "Growth in scope, seniority or responsibility across roles, relevant to this job.",
  },
  impact: {
    label: "Impact",
    hint: "Measurable outcomes the candidate delivered: numbers, results, things shipped or improved.",
  },
  education: {
    label: "Education",
    hint: "Degrees, certifications or training relevant to this job.",
  },
} as const;
/** Share of the skills weight given to must-haves (the rest to nice-to-haves). */
const MUST_SHARE = 0.75;

export type RequisitionWeights = {
  skills: number;
  experience: number;
  career: number;
  impact: number;
  education: number;
  social: number;
  custom: { key: string; label: string; hint: string; weight: number }[];
};

/**
 * The requisition's split as ranking weights and judged dimensions. Social has
 * no evidence in a CV profile, so its points are shared by the rest.
 */
export function weightsFromRequisition(r: RequisitionWeights): {
  weights: Weights;
  dimensions: Dimension[];
} {
  const dimensions: Dimension[] = [
    ...(["career", "impact", "education"] as const)
      .filter((k) => r[k] > 0)
      .map((k) => ({ key: k, ...BUILTIN_DIMENSIONS[k], weight: r[k] })),
    ...r.custom
      .filter((d) => d.weight > 0 && d.label.trim())
      .map((d) => ({ key: `custom:${d.key}`, label: d.label, hint: d.hint, weight: d.weight })),
  ];
  const raw: Weights = {
    must: r.skills * MUST_SHARE,
    nice: r.skills * (1 - MUST_SHARE),
    experience: r.experience,
    ...Object.fromEntries(dimensions.map((d) => [d.key, d.weight])),
  };
  return { weights: normalise(raw), dimensions };
}

function normalise(w: Weights): Weights {
  const total = Object.values(w).reduce((a, b) => a + Math.max(0, b), 0) || 1;
  return Object.fromEntries(Object.entries(w).map(([k, v]) => [k, Math.max(0, v) / total]));
}

/** Stamp of the judged dimensions: changing one re-reviews; changing weights only re-scores. */
export function dimensionsStamp(dimensions: Dimension[]): string {
  if (!dimensions.length) return "";
  return createHash("sha256")
    .update(JSON.stringify(dimensions.map((d) => [d.key, d.label, d.hint])))
    .digest("hex")
    .slice(0, 12);
}
/** Stamp of a requisition's whole split — changes whenever any weight or dimension does. */
export function weightsStamp(r: RequisitionWeights): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        r.skills,
        r.experience,
        r.career,
        r.impact,
        r.education,
        r.social,
        r.custom.map((d) => [d.key, d.label, d.hint, d.weight]),
      ]),
    )
    .digest("hex")
    .slice(0, 16);
}

/** A finished ranking scored with different weights than the role has now. */
export function weightsStale(
  run: { status: string; weightsStamp: string },
  current: Omit<RequisitionWeights, "custom"> & { custom: RequisitionWeights["custom"] | null },
): boolean {
  if (!run.weightsStamp || run.status === "queued" || run.status === "running") return false;
  return run.weightsStamp !== weightsStamp({ ...current, custom: current.custom ?? [] });
}

/** Seconds one AI review takes when the organisation has no history yet. */
const DEFAULT_REVIEW_SECONDS = 8;

/**
 * What re-ranking a role with `next` weights would take. Reviewed people are
 * re-scored from their saved verdicts (no AI); only a change to what the judged
 * dimensions are (added, removed, renamed, re-hinted) sends them back to review.
 */
export async function rerankEstimate(
  orgId: string,
  requisitionId: string,
  next: RequisitionWeights,
): Promise<{ pool: number; reviewed: number; aiReviews: number; minutes: number }> {
  const [rq] = await db
    .select({
      skills: requisitions.weightSkills,
      experience: requisitions.weightExperience,
      career: requisitions.weightCareer,
      impact: requisitions.weightImpact,
      education: requisitions.weightEducation,
      social: requisitions.weightSocial,
      custom: requisitions.customWeights,
    })
    .from(requisitions)
    .where(and(eq(requisitions.id, requisitionId), eq(requisitions.orgId, orgId)))
    .limit(1);
  if (!rq) throw new Error("Requisition not found.");
  const [counts] = await db
    .select({
      pool: sql<number>`count(*)::int`,
      reviewed: sql<number>`count(*) filter (where ${profileMatchScores.reviewStage} = 'judged')::int`,
    })
    .from(profileMatchScores)
    .where(
      and(eq(profileMatchScores.orgId, orgId), eq(profileMatchScores.requisitionId, requisitionId)),
    );
  const pool = counts?.pool ?? 0;
  const reviewed = counts?.reviewed ?? 0;
  const before = dimensionsStamp(
    weightsFromRequisition({ ...rq, custom: rq.custom ?? [] }).dimensions,
  );
  const after = dimensionsStamp(weightsFromRequisition(next).dimensions);
  const aiReviews = before === after ? 0 : reviewed;
  const [lat] = await db
    .select({ ms: sql<number | null>`avg(${aiUsageEvents.durationMs})` })
    .from(aiUsageEvents)
    .where(
      and(
        eq(aiUsageEvents.orgId, orgId),
        eq(aiUsageEvents.feature, "profile_match"),
        sql`${aiUsageEvents.createdAt} > now() - interval '14 days'`,
      ),
    );
  const perReview = lat?.ms ? Number(lat.ms) / 1000 : DEFAULT_REVIEW_SECONDS;
  // Three reviews run at a time; each batch of REVIEW_BATCH waits for the next tick.
  const reviewSeconds = (aiReviews / 3) * perReview;
  const batches = Math.max(1, Math.ceil(aiReviews / REVIEW_BATCH));
  const minutes = Math.max(1, Math.ceil(reviewSeconds / 60 + batches));
  return { pool, reviewed, aiReviews, minutes };
}

export const DEFAULT_WEIGHTS: Record<FactorKey, number> = {
  must: 0.55,
  nice: 0.15,
  experience: 0.15,
  sector: 0.1,
  location: 0.05,
};
export const DEFAULT_TOP_K = 50;
/** A likely match: evidence (claim or CV text) for at least this share of the must-haves. */
export const LIKELY = { mustShare: 0.5, noMustFloor: 0.5 } as const;
/** AI reviews per run; more remaining keeps the run queued for the next tick. */
export const REVIEW_BATCH = 100;
/** Overall score from which a reviewed candidate counts as a strong fit. */
export const STRONG_FIT = 75;

/** Overall score from which a reviewed candidate counts as probable. */
export const PROBABLE_FIT = 60;

/**
 * How far down the evidence ranking the AI reviews: the top K, then another
 * REVIEW_BATCH each time the last stretch is fully reviewed and still held a
 * strong fit. `overall` holds current (unchanged-profile) verdicts only.
 */
export function reviewReach(
  rankedIds: string[],
  overall: Map<string, number | null>,
  topK: number,
  batch = REVIEW_BATCH,
): number {
  let start = 0;
  let reach = Math.min(topK, rankedIds.length);
  while (reach < rankedIds.length) {
    const stretch = rankedIds.slice(start, reach);
    if (!stretch.every((id) => overall.has(id))) break;
    if (!stretch.some((id) => (overall.get(id) ?? 0) >= STRONG_FIT)) break;
    start = reach;
    reach = Math.min(rankedIds.length, reach + batch);
  }
  return reach;
}

/** Did the quick scan find enough evidence that the AI should review this candidate? */
export function isLikelyMatch(r: CoarseResult): boolean {
  const must = r.requirementHits.filter((h) => h.kind === "must");
  if (!must.length) return r.score >= LIKELY.noMustFloor;
  const credit = must.reduce(
    (n, h) => n + (h.score <= 0 ? 0 : h.derived ? DERIVED.mustCredit : 1),
    0,
  );
  return credit / must.length >= LIKELY.mustShare;
}
/**
 * Competencies (src/server/candidates/competencies.server.ts) count as partial
 * evidence: a must-have met only by one counts `mustCredit` of a hit toward
 * the review bar, and ranks at `weight` of a claim of the same strength.
 * Tuned on the recall gate (docs/search-meaning-study.md §6).
 */
export const DERIVED = { weight: 0.6, mustCredit: 0.5 } as const;
const STRENGTH_WEIGHT = { demonstrated: 1, listed: 0.6, inferred: 0.4 } as const;
const TEXT_ONLY_WEIGHT = 0.35;
const JUDGE_CLAIMS_CAP = 120;

/* ------------------------------------------------------------ inputs */

export type IndexHit = {
  /** Null when the concept's label was found in the CV text outside any claim. */
  claimId: string | null;
  versionId: string;
  term: string;
  strength: keyof typeof STRENGTH_WEIGHT;
  source: "claim" | "ai" | "competency" | "meaning" | "label";
};

/**
 * How requirements are matched: through the concept index, through words in
 * the CV, or both (a hit either way). Set by the recall gate to compare paths.
 */
export const MATCHING = {
  by: (process.env["CONCEPT_INDEX"] !== "off" ? "both" : "words") as "index" | "words" | "both",
};

export type PoolCandidate = {
  id: string;
  experienceYears: number;
  location: string | null;
  text: string;
  claims: {
    id: string;
    versionId: string;
    type: string;
    value: string;
    key: string;
    passage: string;
    strength: keyof typeof STRENGTH_WEIGHT;
    /** key + passage, normalised once for term matching. */
    hay?: string;
    /** A competency derived from the claims, not a claim of its own (kept out of the AI review). */
    derived?: boolean;
  }[];
  /** The CV's detected language (null = not detected). */
  cvLanguage?: string | null;
  /** CV text as written (for case-sensitive abbreviations). */
  raw?: string;
  /** Concept index (src/server/candidates/concept-index.server.ts), by concept id. */
  concepts?: Map<string, IndexHit>;
  /** Facts from the CV: years per field, degree, shifts (cv-facts.server.ts). */
  facts?: CandidateFacts;
  stamp: string;
};

export type Expansion = {
  requirement: string;
  kind: "must" | "nice";
  terms: string[];
  /** Spoken-language concepts the requirement names (checked against the index). */
  languages?: string[];
  /** CEFR level (1–6) the JD asks for these languages; checked against the CV's facts. */
  languageMin?: number;
  /** Thesaurus translations, searched only in CVs written in that language. */
  byLang?: Record<string, string[]>;
  /** Abbreviations (RAN), matched case-sensitively as whole words in the raw text. */
  exact?: string[];
  /** Thesaurus concepts the requirement links to — matched against the concept index. */
  concepts?: string[];
};

/** Organisation default factor weights (used when a requisition has none of its own). */
export function normaliseWeights(w?: Partial<Record<FactorKey, number>> | null): Weights {
  return normalise({ ...DEFAULT_WEIGHTS, ...(w ?? {}) });
}

/** Words that carry no matching signal inside a long requirement sentence. */
const STOP = new Set(
  "a an and or the of in on at to for with within across including such as e g eg ie other related experience years year professional strong proven ideally gained preferably ability skills skill knowledge understanding good excellent etc genuine interest background working environment capacity".split(
    " ",
  ),
);

/** Deterministic fallback terms for a requirement sentence (used with or without AI expansion). */
export function fallbackTerms(requirement: string): string[] {
  const parts = requirement
    .toLowerCase()
    .split(/[,;/()]| or | and /)
    .map((p) =>
      p
        .replace(/[^\p{L}\p{N}\s+#.-]/gu, " ")
        .split(/\s+/)
        .filter((w) => w && !STOP.has(w))
        .join(" ")
        .trim(),
    )
    .filter((p) => p.length >= 3 && p.split(" ").length <= 4);
  return [...new Set(parts)].slice(0, 12);
}

/* ----------------------------------------------------- evidence pass */

export type CoarseResult = {
  candidateId: string;
  score: number;
  factors: MatchFactor[];
  requirementHits: {
    requirement: string;
    kind: "must" | "nice";
    score: number;
    evidence: MatchEvidenceRef[];
    /** Met only by a competency read from the work, not by the CV's own words. */
    derived?: boolean;
  }[];
  knockouts: MatchKnockout[];
};

export function coarseScore(
  c: PoolCandidate,
  req: RequirementProfile,
  expansions: Expansion[],
  weights: Weights,
  sectorTerms: string[],
): CoarseResult {
  const hits = expansions.map((e) => {
    const local = (c.cvLanguage && e.byLang?.[c.cvLanguage]) || [];
    const terms = [...new Set([...e.terms, ...local].map(normTerm).filter(Boolean))];
    const exact = e.exact ?? [];
    let best = 0;
    let literal = false;
    let ev: MatchEvidenceRef[] = [];
    if (MATCHING.by !== "words" && c.concepts && e.concepts?.length) {
      for (const id of e.concepts) {
        const h = c.concepts.get(id);
        if (!h) continue;
        const comp = h.source === "competency";
        if (!comp) literal = true;
        // CV text outside any claim: weighed like words' text-only hit, nothing to cite.
        if (!h.claimId) {
          best = Math.max(best, TEXT_ONLY_WEIGHT);
          continue;
        }
        const w = STRENGTH_WEIGHT[h.strength] * (comp ? DERIVED.weight : 1);
        if (w > best) {
          best = w;
          const cl = c.claims.find((x) => x.id === h.claimId);
          ev = [{ claimId: h.claimId, versionId: h.versionId, passage: cl?.passage ?? h.term }];
        }
      }
    }
    // A fact the requirement asks (years in a field, degree, shifts, spoken
    // languages), checked against facts computed from the CV.
    if (MATCHING.by !== "words") {
      const rule = factRule(e.requirement, e.languages, e.languageMin);
      if (
        rule &&
        meetsRule(
          rule,
          c.facts,
          e.concepts ?? [],
          (id) => !!c.concepts?.has(id),
          e.languages,
          c.experienceYears,
        )
      ) {
        // Like a competency: counts half toward the must-have bar unless the CV
        // also says it outright (a fact most of the pool meets would otherwise
        // send far more CVs for review).
        best = Math.max(best, STRENGTH_WEIGHT.listed * DERIVED.weight);
      }
    }
    for (const cl of MATCHING.by === "index" ? [] : c.claims) {
      const hay = cl.hay ?? normTerm(`${cl.key} ${cl.passage}`);
      if (
        !terms.some((t) => termHit(hay, t)) &&
        !exact.some((a) => exactHit(`${cl.value ?? ""} ${cl.passage}`, a))
      )
        continue;
      // A competency read from the work is weaker than the CV saying it.
      if (!cl.derived) literal = true;
      const w = STRENGTH_WEIGHT[cl.strength] * (cl.derived ? DERIVED.weight : 1);
      if (w > best) {
        best = w;
        ev = [{ claimId: cl.id, versionId: cl.versionId, passage: cl.passage }];
      }
    }
    if (
      MATCHING.by !== "index" &&
      !literal &&
      (terms.some((t) => termHit(c.text, t)) || exact.some((a) => exactHit(c.raw ?? "", a)))
    ) {
      best = Math.max(best, TEXT_ONLY_WEIGHT);
      literal = true;
    }
    return {
      requirement: e.requirement,
      kind: e.kind,
      score: best,
      evidence: ev,
      ...(best > 0 && !literal ? { derived: true } : {}),
    };
  });
  const avg = (k: "must" | "nice") => {
    const xs = hits.filter((h) => h.kind === k);
    return xs.length ? xs.reduce((a, h) => a + h.score, 0) / xs.length : null;
  };

  const knockouts: MatchKnockout[] = [];
  // Experience band: inside → 1; short of the minimum scales down; far over a
  // stated maximum is a soft mismatch, never a rejection.
  let experience = 0.5;
  const band = req.experienceYears;
  const yrs = c.experienceYears;
  if (band && (band.min != null || band.max != null) && yrs > 0) {
    const min = band.min ?? 0;
    const max = band.max ?? Infinity;
    if (yrs >= min && yrs <= max) experience = 1;
    else if (yrs < min) experience = Math.max(0, 1 - (min - yrs) / Math.max(min, 1));
    else experience = yrs <= max * 1.5 ? 0.7 : 0.4;
    if (yrs < min * 0.5)
      knockouts.push({ kind: "experience", detail: `${yrs} years vs ${min}+ required` });
  }

  // Location: remote roles always fit; otherwise the stated country or city.
  let location = 0.5;
  const loc = (c.location ?? "").toLowerCase();
  const country = (req.location.country ?? "").toLowerCase();
  const city = (req.location.city ?? "").toLowerCase();
  if (req.location.remotePolicy === "remote") location = 1;
  else if (country || city) {
    const near =
      (country && loc.includes(country)) ||
      (city && loc.includes(city)) ||
      (country === "uk" && /united kingdom|england|scotland|wales|london/.test(loc)) ||
      (country === "united kingdom" && /\buk\b|england|scotland|wales|london/.test(loc));
    location = !loc ? 0.5 : near ? 1 : 0.2;
    if (loc && !near && req.location.remotePolicy === "onsite")
      knockouts.push({
        kind: "location",
        detail: `${c.location} vs ${[city, country].filter(Boolean).join(", ")}`,
      });
  }

  // Sector: the JD's sector (and the tenant's matching taxonomy term) in the evidence.
  let sector = 0.5;
  const s = (req.sector ?? "").toLowerCase();
  if (s && s !== "unknown") {
    const terms = [
      s,
      ...sectorTerms.map((t) => t.toLowerCase()).filter((t) => t.includes(s) || s.includes(t)),
    ].map(normTerm);
    const claimHit = c.claims.some((cl) =>
      terms.some((t) => termHit(cl.hay ?? normTerm(`${cl.key} ${cl.passage}`), t)),
    );
    sector = claimHit ? 1 : terms.some((t) => termHit(c.text, t)) ? 0.7 : 0.1;
  }

  const must = avg("must");
  const nice = avg("nice");
  const factorList: [FactorKey, number | null, MatchEvidenceRef[]][] = [
    [
      "must",
      must,
      hits
        .filter((h) => h.kind === "must")
        .flatMap((h) => h.evidence)
        .slice(0, 6),
    ],
    [
      "nice",
      nice,
      hits
        .filter((h) => h.kind === "nice")
        .flatMap((h) => h.evidence)
        .slice(0, 4),
    ],
    ["experience", experience, []],
    ["sector", sector, []],
    ["location", location, []],
  ];
  // A factor the JD does not define, or switched off (weight 0), does not count.
  const present = factorList.filter(([k, v]) => v !== null && (weights[k] ?? 0) > 0) as [
    FactorKey,
    number,
    MatchEvidenceRef[],
  ][];
  const wsum = present.reduce((a, [k]) => a + (weights[k] ?? 0), 0) || 1;
  const score = present.reduce((a, [k, v]) => a + ((weights[k] ?? 0) / wsum) * v, 0);
  return {
    candidateId: c.id,
    score: Math.round(score * 1000) / 1000,
    factors: present.map(([key, v, evidence]) => ({
      key,
      score: Math.round(v * 100) / 100,
      weight: Math.round(((weights[key] ?? 0) / wsum) * 100) / 100,
      evidence,
    })),
    requirementHits: hits,
    knockouts,
  };
}

/* -------------------------------------------------- requirement review */

/**
 * One verdict. Models name the fields inconsistently (requirement_id,
 * supporting_claims, …) and may cite more than six claims: both are
 * normalised here rather than rejecting the whole review.
 */
const Verdict = z.preprocess(
  (v) => {
    if (!v || typeof v !== "object") return v;
    const o = v as Record<string, unknown>;
    const ids =
      o["claimIds"] ?? o["claim_ids"] ?? o["supporting_claims"] ?? o["claims"] ?? o["evidence"];
    return {
      id: o["id"] ?? o["requirement_id"] ?? o["dimension_id"] ?? o["requirementId"],
      verdict: typeof o["verdict"] === "string" ? o["verdict"].toLowerCase() : o["verdict"],
      claimIds: Array.isArray(ids) ? ids.filter((x) => typeof x === "string").slice(0, 6) : [],
      note: o["note"] ?? null,
    };
  },
  z.object({
    id: z.string().max(8),
    verdict: z.enum(["met", "partial", "missing"]),
    claimIds: z.array(z.string().max(8)).max(6).default([]),
    note: z.string().max(240).nullish().catch(null),
  }),
);

export const JudgeSchema = z.object({
  requirements: z.array(Verdict).max(60),
  dimensions: z.array(Verdict).max(12).default([]),
  knockouts: z
    .array(
      z.object({
        kind: z.enum(["location", "right_to_work", "language", "experience"]),
        detail: z.string().max(200),
      }),
    )
    .max(6)
    .catch([])
    .default([]),
  rationale: z.string().max(700).catch(""),
});
type JudgeOut = z.infer<typeof JudgeSchema>;

const JUDGE_SYSTEM =
  "\nYou assess one candidate against one job's requirements for a recruiter. " +
  "For every requirement (ids R1, R2, …) give verdict met | partial | missing and cite the claim ids " +
  "(C1, C2, …) from the candidate profile that support it. Cite only claims that genuinely support the " +
  "requirement; with no supporting claim the verdict is missing. 'partial' means related but weaker or " +
  "narrower evidence. Equivalent wording counts (e.g. business development ≈ B2B sales). " +
  "Then, for every scoring dimension (ids D1, D2, …) judge the same way in `dimensions`, using the " +
  "dimension's description of what counts, and cite the supporting claim ids. " +
  "List knockouts only for location, right to work, language or experience clearly in conflict with the job. " +
  "rationale: 2–3 plain sentences a recruiter can read, naming the strongest evidence and the main gap. " +
  "Judge only what the profile shows; never assume. Respond with JSON only, exactly in this shape: " +
  '{"requirements":[{"id":"R1","verdict":"met","claimIds":["C3","C7"],"note":null}],' +
  '"dimensions":[{"id":"D1","verdict":"partial","claimIds":["C2"],"note":null}],' +
  '"knockouts":[{"kind":"location","detail":"…"}],"rationale":"…"} — at most 6 claim ids per item.';

function stableId(prefix: string, i: number) {
  return `${prefix}${i + 1}`;
}

export function scoreFromVerdicts(
  reqs: MatchRequirement[],
  coarse: CoarseResult,
  weights: Weights,
  dimensions: Dimension[] = [],
): { overall: number; factors: MatchFactor[] } {
  const val = (r: MatchRequirement) =>
    r.verdict === "missing"
      ? 0
      : (r.verdict === "met" ? 1 : 0.5) * (r.strength ? STRENGTH_WEIGHT[r.strength] : 0.5);
  const avg = (k: "must" | "nice") => {
    const xs = reqs.filter((r) => r.kind === k);
    return xs.length ? xs.reduce((a, r) => a + val(r), 0) / xs.length : null;
  };
  const byKey = new Map(coarse.factors.map((f) => [f.key, f]));
  const parts: [string, number | null, MatchEvidenceRef[], string | undefined][] = [
    [
      "must",
      avg("must"),
      reqs
        .filter((r) => r.kind === "must")
        .flatMap((r) => r.evidence)
        .slice(0, 8),
      undefined,
    ],
    [
      "nice",
      avg("nice"),
      reqs
        .filter((r) => r.kind === "nice")
        .flatMap((r) => r.evidence)
        .slice(0, 4),
      undefined,
    ],
    ["experience", byKey.get("experience")?.score ?? null, [], undefined],
    ["sector", byKey.get("sector")?.score ?? null, [], undefined],
    ["location", byKey.get("location")?.score ?? null, [], undefined],
    ...dimensions.map((d): [string, number | null, MatchEvidenceRef[], string] => {
      const r = reqs.find((x) => x.kind === "dimension" && x.key === d.key);
      return [d.key, r ? val(r) : null, r?.evidence.slice(0, 4) ?? [], d.label];
    }),
  ];
  const present = parts.filter(([k, v]) => v !== null && (weights[k] ?? 0) > 0) as [
    string,
    number,
    MatchEvidenceRef[],
    string | undefined,
  ][];
  const wsum = present.reduce((a, [k]) => a + (weights[k] ?? 0), 0) || 1;
  const overall = present.reduce((a, [k, v]) => a + ((weights[k] ?? 0) / wsum) * v, 0);
  return {
    overall: Math.round(overall * 100),
    factors: present.map(([key, v, evidence, label]) => ({
      key,
      ...(label ? { label } : {}),
      score: Math.round(v * 100) / 100,
      weight: Math.round(((weights[key] ?? 0) / wsum) * 100) / 100,
      evidence,
    })),
  };
}

async function judgeCandidate(
  orgId: string,
  requisitionId: string,
  req: RequirementProfile,
  c: PoolCandidate,
  coarse: CoarseResult,
  weights: Weights,
  dimensions: Dimension[],
): Promise<{
  overall: number;
  factors: MatchFactor[];
  requirements: MatchRequirement[];
  knockouts: MatchKnockout[];
  rationale: string;
} | null> {
  const reqList = [
    ...req.mustHave.map((r) => ({ text: r, kind: "must" as const })),
    ...req.niceToHave.map((r) => ({ text: r, kind: "nice" as const })),
  ];
  if (!reqList.length) return null;
  const claims = c.claims
    .filter((cl) => !cl.derived)
    .sort((a, b) => STRENGTH_WEIGHT[b.strength] - STRENGTH_WEIGHT[a.strength])
    .slice(0, JUDGE_CLAIMS_CAP);
  const job = [
    `Title: ${req.title}`,
    req.sector && req.sector !== "unknown" ? `Sector: ${req.sector}` : "",
    req.experienceYears
      ? `Experience: ${yearBandLabel(req.experienceYears.min ?? 0, req.experienceYears.max ?? Infinity)}`
      : "",
    `Location: ${[req.location.city, req.location.country].filter(Boolean).join(", ") || "unknown"} (${req.location.remotePolicy})`,
    req.rightToWork ? `Right to work: ${req.rightToWork}` : "",
    req.languages.length
      ? `Languages: ${req.languages.map((l) => (l.level ? `${l.name} (${l.level})` : l.name)).join(", ")}`
      : "",
    ...reqList.map((r, i) => `${stableId("R", i)} [${r.kind}] ${r.text}`),
    ...dimensions.map((d, i) => `${stableId("D", i)} [dimension] ${d.label}: ${d.hint}`),
  ]
    .filter(Boolean)
    .join("\n");
  const profile = [
    `Experience years (parsed): ${c.experienceYears || "unknown"}`,
    `Location: ${c.location ?? "unknown"}`,
    ...claims.map(
      (cl, i) =>
        `${stableId("C", i)} ${cl.type} "${cl.value}" (${cl.strength}): ${cl.passage.slice(0, 220)}`,
    ),
    claims.length ? "" : `CV text: ${c.text.slice(0, 6000)}`,
  ]
    .filter(Boolean)
    .join("\n");

  const { aiJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
  const { withAiSubject } = await import("../agents/context");
  const res = await withAiSubject({ candidateId: c.id, requisitionId }, () =>
    aiJson<JudgeOut>({
      system: INJECTION_RULES + JUDGE_SYSTEM,
      prompt: `${untrusted("job_requirements", job)}\n\n${untrusted("candidate_profile", profile)}`,
      orgId,
      feature: "profile_match",
      schema: JudgeSchema,
    }),
  );
  if (!res.ok) return null;

  const byClaim = new Map(claims.map((cl, i) => [stableId("C", i), cl]));
  const byReq = new Map(
    [...res.data.requirements, ...res.data.dimensions].map((r) => [r.id, r] as const),
  );
  const items = [
    ...reqList.map((r, i) => ({ ...r, id: stableId("R", i), key: undefined })),
    ...dimensions.map((d, i) => ({
      text: d.label,
      kind: "dimension" as const,
      id: stableId("D", i),
      key: d.key,
    })),
  ];
  const requirements: MatchRequirement[] = items.map((r) => {
    const v = byReq.get(r.id);
    // Only citations that resolve to this candidate's claims count as evidence.
    const cited = (v?.claimIds ?? []).map((id) => byClaim.get(id)).filter((x) => x !== undefined);
    let verdict = v?.verdict ?? "missing";
    if (verdict !== "missing" && cited.length === 0 && claims.length > 0) verdict = "missing";
    const strength = cited.length
      ? cited.reduce<keyof typeof STRENGTH_WEIGHT>(
          (m, x) => (STRENGTH_WEIGHT[x.strength] > STRENGTH_WEIGHT[m] ? x.strength : m),
          "inferred",
        )
      : verdict === "missing"
        ? null
        : "listed";
    return {
      requirement: r.text,
      kind: r.kind,
      ...(r.key ? { key: r.key } : {}),
      verdict,
      strength,
      evidence: cited.map((x) => ({ claimId: x.id, versionId: x.versionId, passage: x.passage })),
      note: v?.note ?? null,
    };
  });
  const { overall, factors } = scoreFromVerdicts(requirements, coarse, weights, dimensions);
  const knockouts = dedupeKnockouts([...coarse.knockouts, ...res.data.knockouts]);
  return { overall, factors, requirements, knockouts, rationale: res.data.rationale.trim() };
}

function dedupeKnockouts(k: MatchKnockout[]): MatchKnockout[] {
  const seen = new Set<string>();
  return k.filter((x) => (seen.has(x.kind) ? false : (seen.add(x.kind), true)));
}

/* ------------------------------------------------------------ the run */

async function latestRequirementProfile(
  orgId: string,
  requisitionId: string,
): Promise<RequirementProfile | null> {
  const [row] = await db
    .select({ profile: jdRequirementProfiles.profile })
    .from(jdRequirementProfiles)
    .where(
      and(
        eq(jdRequirementProfiles.orgId, orgId),
        eq(jdRequirementProfiles.requisitionId, requisitionId),
      ),
    )
    .orderBy(desc(jdRequirementProfiles.createdAt))
    .limit(1);
  return row?.profile ?? null;
}

/**
 * Search terms per requirement: the role's AI expansion (cached per profile)
 * merged with the organisation thesaurus — the concepts each requirement names,
 * with their abbreviations (case-sensitive), synonyms and translations. A
 * thesaurus failure never stops ranking.
 */
async function expansionsFor(
  orgId: string,
  requisitionId: string,
  req: RequirementProfile,
): Promise<Expansion[]> {
  const base = await aiExpansionsFor(orgId, requisitionId, req);
  let out = base;
  try {
    out = await withThesaurus(orgId, requisitionId, req.title, base);
  } catch (e) {
    log.warn("profile_match.thesaurus_failed", { org_id: orgId, error: e as Error });
  }
  try {
    return await withJdLanguages(orgId, req, out);
  } catch (e) {
    log.warn("profile_match.languages_failed", { org_id: orgId, error: e as Error });
    return out;
  }
}

/**
 * The JD's spoken languages (languages[{name, level}] — level a CEFR code read
 * by the parser), placed on their concepts through the thesaurus: a requirement
 * already naming that language carries its level; a language no requirement
 * names is added as a must-have. Matching compares levels as numbers.
 */
export async function withJdLanguages(
  orgId: string,
  req: Pick<RequirementProfile, "languages">,
  expansions: Expansion[],
): Promise<Expansion[]> {
  if (!req.languages?.length) return expansions;
  const { resolveText } = await import("../thesaurus/thesaurus.server");
  const out = expansions.map((e) => ({ ...e }));
  for (const l of req.languages) {
    const conceptId = (await resolveText(orgId, l.name))?.concepts[0];
    if (!conceptId) continue;
    const min = cefrRank(l.level);
    const named = out.filter((e) => e.languages?.includes(conceptId));
    if (named.length) {
      for (const e of named) if (min) e.languageMin = Math.max(e.languageMin ?? 0, min);
    } else
      out.push({
        requirement: l.level ? `${l.name} (${l.level})` : l.name,
        kind: "must",
        terms: [],
        languages: [conceptId],
        ...(min ? { languageMin: min } : {}),
      });
  }
  return out;
}

/** Most case-insensitive terms searched per requirement once the thesaurus is merged in. */
const MAX_TERMS = 40;

export async function withThesaurus(
  orgId: string,
  requisitionId: string,
  title: string,
  base: Expansion[],
): Promise<Expansion[]> {
  const t = await import("../thesaurus/thesaurus.server");
  await t.linkRequirements(
    orgId,
    requisitionId,
    title,
    base.map((e) => e.requirement),
  );
  const resolved = await t.resolveRequirements(orgId, requisitionId);
  const langs = await t.poolLanguages(orgId);
  if (langs.length)
    await t.ensureTranslations(
      orgId,
      [...new Set([...resolved.values()].flatMap((r) => r.concepts))],
      langs,
    );
  const final = langs.length ? await t.resolveRequirements(orgId, requisitionId) : resolved;
  const spoken = await t.requirementLanguages(orgId, requisitionId);
  return base.map((e) => {
    const r = final.get(e.requirement);
    const languages = spoken.get(e.requirement);
    if (!r) return languages ? { ...e, languages } : e;
    // An abbreviation is searched only as written ("RAN"): drop its lower-case
    // twin from the AI word list, which also matched the verb "ran".
    const abbr = new Set(r.exact.map((a) => normTerm(a)));
    const terms = [...new Set([...r.terms, ...e.terms.map(normTerm).filter((x) => !abbr.has(x))])];
    return {
      ...e,
      terms: terms.slice(0, MAX_TERMS),
      exact: r.exact,
      byLang: r.byLang,
      concepts: r.concepts,
      ...(languages ? { languages } : {}),
    };
  });
}

async function aiExpansionsFor(
  orgId: string,
  requisitionId: string,
  req: RequirementProfile,
): Promise<Expansion[]> {
  const stamp = createHash("sha256")
    .update(JSON.stringify([req.title, req.mustHave, req.niceToHave]))
    .digest("hex")
    .slice(0, 16);
  const [run] = await db
    .select({ expansions: profileMatchRuns.expansions, stamp: profileMatchRuns.expansionsStamp })
    .from(profileMatchRuns)
    .where(
      and(eq(profileMatchRuns.requisitionId, requisitionId), eq(profileMatchRuns.orgId, orgId)),
    )
    .limit(1);
  if (run && run.stamp === stamp && run.expansions.length) return run.expansions;

  const reqs = [
    ...req.mustHave.map((r) => ({ requirement: r, kind: "must" as const })),
    ...req.niceToHave.map((r) => ({ requirement: r, kind: "nice" as const })),
  ];
  let ai: { skill: string; terms: string[] }[] = [];
  try {
    const { expandSkills } = await import("../agents/talent-search.server");
    ai = await expandSkills(
      orgId,
      req.title,
      reqs.map((r) => r.requirement),
    );
  } catch (e) {
    log.warn("profile_match.expand_failed", { org_id: orgId, error: e as Error });
  }
  const bySkill = new Map(ai.map((a) => [a.skill, a.terms]));
  const expansions = reqs.map((r) => ({
    ...r,
    terms: [
      ...new Set(
        [
          ...(bySkill.get(r.requirement) ?? []).filter((t) => t.length <= 60),
          ...fallbackTerms(r.requirement),
        ].map((t) => t.toLowerCase().trim()),
      ),
    ].slice(0, 20),
  }));
  await db
    .insert(profileMatchRuns)
    .values({ requisitionId, orgId, expansions, expansionsStamp: stamp })
    .onConflictDoUpdate({
      target: profileMatchRuns.requisitionId,
      set: { expansions, expansionsStamp: stamp, updatedAt: new Date() },
    });
  return expansions;
}

/** The eligible pool: org, not merged, consented, pool-use (or already applied to this role). */
export async function loadPool(orgId: string, requisitionId: string): Promise<PoolCandidate[]> {
  const applied = db
    .select({ id: applications.candidateId })
    .from(applications)
    .where(and(eq(applications.orgId, orgId), eq(applications.requisitionId, requisitionId)));
  const rows = await db
    .select({
      id: candidates.id,
      experienceYears: candidates.experienceYears,
      location: candidates.location,
      resumeText: candidates.resumeText,
      skills: candidates.skills,
      cvLanguage: candidates.cvLanguage,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.orgId, orgId),
        isNull(candidates.mergedIntoId),
        eq(candidates.consentGiven, true),
        or(eq(candidates.poolUse, "pool"), inArray(candidates.id, applied)),
      ),
    );
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const claimRows: (typeof candidateClaims.$inferSelect & { vAt: Date })[] = [];
  for (let i = 0; i < ids.length; i += 1000) {
    const part = await db
      .select({ c: candidateClaims, vAt: candidateCvVersions.createdAt })
      .from(candidateClaims)
      .innerJoin(candidateCvVersions, eq(candidateCvVersions.id, candidateClaims.versionId))
      .where(
        and(
          eq(candidateClaims.orgId, orgId),
          inArray(candidateClaims.candidateId, ids.slice(i, i + 1000)),
          eq(candidateCvVersions.accepted, true),
        ),
      );
    for (const p of part) claimRows.push({ ...p.c, vAt: p.vAt });
  }
  // Competencies the work shows (docs/search-meaning-study.md §3B) are evidence
  // like claims: each cites the claim that shows it.
  const { conceptsFor } = await import("./concept-index.server");
  const index = new Map<string, Map<string, IndexHit>>();
  for (const k of await conceptsFor(orgId, ids)) {
    let m = index.get(k.candidateId);
    if (!m) index.set(k.candidateId, (m = new Map()));
    m.set(k.conceptId, k);
  }
  const facts = MATCHING.by !== "words" ? await factsFor(orgId, ids) : new Map();
  const { competenciesFor } = await import("./competencies.server");
  const comps = new Map<string, Awaited<ReturnType<typeof competenciesFor>>>();
  for (const k of await competenciesFor(orgId, ids)) {
    const g = comps.get(k.candidateId);
    if (g) g.push(k);
    else comps.set(k.candidateId, [k]);
  }
  const byCand = new Map<string, typeof claimRows>();
  for (const c of claimRows) {
    const g = byCand.get(c.candidateId);
    if (g) g.push(c);
    else byCand.set(c.candidateId, [c]);
  }
  return rows.map((r) => {
    const cl = byCand.get(r.id) ?? [];
    const latest = cl.reduce((m, c) => Math.max(m, c.vAt.getTime()), 0);
    return {
      id: r.id,
      experienceYears: Number(r.experienceYears) || 0,
      location: r.location,
      text: normTerm(`${(r.resumeText ?? "").slice(0, 30000)} ${(r.skills ?? []).join(" ")}`),
      raw: `${(r.resumeText ?? "").slice(0, 30000)} ${(r.skills ?? []).join(" ")}`,
      cvLanguage: r.cvLanguage,
      concepts: index.get(r.id) ?? new Map(),
      facts: facts.get(r.id),
      claims: cl
        .map((c) => ({
          id: c.id,
          versionId: c.versionId,
          type: c.claimType,
          value: c.rawValue,
          key: c.normalisedValue,
          passage: c.passage,
          strength: c.evidenceStrength,
          hay: normTerm(`${c.normalisedValue} ${c.passage}`),
        }))
        .concat(
          (comps.get(r.id) ?? []).map((k) => ({
            id: k.claimId,
            versionId: k.versionId,
            type: "skill" as const,
            // Abbreviations of the concept match as written against the value.
            value: k.labels.join(" "),
            key: k.label,
            passage: k.passage,
            strength: k.strength,
            hay: normTerm(`${k.label} ${k.labels.join(" ")}`),
            derived: true,
          })),
        ),
      stamp: `${cl.length}:${latest}:${r.experienceYears}:${r.location ?? ""}`,
    };
  });
}

export type RunOutcome = {
  status: "done" | "continuing" | "deferred" | "no_profile" | "not_approved";
  pool: number;
  judged: number;
};

/** Strong-on-review CVs per run whose wording the thesaurus learns from. */
const MISS_LEARN_CAP = 20;

/** The language most of the pool is written in (default English). */
export function homeLanguage(pool: { cvLanguage?: string | null }[]): string {
  const n = new Map<string, number>();
  for (const c of pool) if (c.cvLanguage) n.set(c.cvLanguage, (n.get(c.cvLanguage) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "en";
}

/** A CV written in another language than the pool's main one, with any sign of the role. */
export function otherLanguageSignal(
  c: { cvLanguage?: string | null },
  r: CoarseResult,
  home: string,
): boolean {
  if (!c.cvLanguage || c.cvLanguage === home) return false;
  // At least half the must-haves found (translations included), or the
  // sector named plus one must-have — one stray hit is not enough.
  const musts = r.requirementHits.filter((h) => h.kind === "must");
  const met = musts.filter((h) => h.score > 0).length;
  if (!musts.length) return false;
  const sector = r.factors.some((f) => f.key === "sector" && f.score >= 0.7);
  return met >= Math.ceil(musts.length / 2) || (sector && met >= 1);
}

/** Rank the whole pool for one requisition; review the top K. Idempotent. */
export async function runRequisitionMatch(
  orgId: string,
  requisitionId: string,
  opts: {
    topK?: number;
    weights?: RequisitionWeights | null;
    /** Reviews this run (tests); defaults to REVIEW_BATCH. */
    batch?: number;
  } = {},
): Promise<RunOutcome> {
  const [rq] = await db
    .select({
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
    .where(and(eq(requisitions.id, requisitionId), eq(requisitions.orgId, orgId)))
    .limit(1);
  if (!rq || rq.status !== "approved") return { status: "not_approved", pool: 0, judged: 0 };
  const req = await latestRequirementProfile(orgId, requisitionId);
  if (!req) return { status: "no_profile", pool: 0, judged: 0 };

  const { profileOf } = await import("@/lib/capabilities.server");
  const settings = (await profileOf(orgId)).settings;
  const { weights, dimensions } = weightsFromRequisition(
    opts.weights ?? { ...rq, custom: rq.custom ?? [] },
  );
  const dimStamp = dimensionsStamp(dimensions);
  const stampOf = (c: PoolCandidate) => (dimStamp ? `${c.stamp}|${dimStamp}` : c.stamp);
  const topK = opts.topK ?? settings.profileMatchTopK ?? DEFAULT_TOP_K;

  const expansions = await expansionsFor(orgId, requisitionId, req);
  const { sectorTerms } = await import("@/lib/jd-import.server");
  const sectors = await sectorTerms(orgId).catch(() => [] as string[]);
  const pool = await loadPool(orgId, requisitionId);
  const coarse = pool
    .map((c) => ({ c, r: coarseScore(c, req, expansions, weights, sectors) }))
    .sort((a, b) => b.r.score - a.r.score);

  const existing = await db
    .select({
      candidateId: profileMatchScores.candidateId,
      stage: profileMatchScores.reviewStage,
      stamp: profileMatchScores.profileStamp,
      requirements: profileMatchScores.requirements,
      overall: profileMatchScores.overallScore,
    })
    .from(profileMatchScores)
    .where(
      and(eq(profileMatchScores.orgId, orgId), eq(profileMatchScores.requisitionId, requisitionId)),
    );
  const prior = new Map(existing.map((e) => [e.candidateId, e]));

  // Evidence pass for everyone: upsert coarse fields, keep judged results.
  for (let i = 0; i < coarse.length; i += 500) {
    const chunk = coarse.slice(i, i + 500).map(({ c, r }, j) => ({
      orgId,
      requisitionId,
      candidateId: c.id,
      coarseScore: String(r.score),
      coarseRank: i + j + 1,
      likelyMatch: isLikelyMatch(r),
      factors: r.factors,
      knockouts: r.knockouts,
      computedAt: new Date(),
    }));
    await db
      .insert(profileMatchScores)
      .values(chunk)
      .onConflictDoUpdate({
        target: [profileMatchScores.requisitionId, profileMatchScores.candidateId],
        set: {
          coarseScore: sql`excluded.coarse_score`,
          coarseRank: sql`excluded.coarse_rank`,
          likelyMatch: sql`excluded.likely_match`,
          computedAt: sql`excluded.computed_at`,
          factors: sql`case when ${profileMatchScores.reviewStage} = 'judged' then ${profileMatchScores.factors} else excluded.factors end`,
          knockouts: sql`case when ${profileMatchScores.reviewStage} = 'judged' then ${profileMatchScores.knockouts} else excluded.knockouts end`,
        },
      });
  }

  // Requirement review for every keyword match and everyone within the reach,
  // best first, whose profile changed (or was never reviewed) — a batch per run.
  const batch = opts.batch ?? REVIEW_BATCH;
  const rankedIds = coarse.map(({ c }) => c.id);
  const current = new Map<string, number | null>();
  for (const { c } of coarse) {
    const p = prior.get(c.id);
    if (p && p.stage === "judged" && p.stamp === stampOf(c)) current.set(c.id, p.overall);
  }
  const reach = reviewReach(rankedIds, current, topK, batch);
  // Safety net: a CV not in the pool's main language that shows any sign of the
  // role is reviewed even when the keyword pass ranks it low — the AI reads it
  // in its own language; the keyword pass may not.
  const home = homeLanguage(pool);
  const due = coarse.filter(({ c, r }, i) => {
    if (i >= reach && !isLikelyMatch(r) && !otherLanguageSignal(c, r, home)) return false;
    return !current.has(c.id);
  });
  const top = due.slice(0, batch);

  // Reviewed and unchanged: the verdicts stand, but the weights may have moved —
  // re-score from the saved verdicts, no AI call.
  const reviewIds = new Set(top.map(({ c }) => c.id));
  for (const { c, r } of coarse) {
    const p = prior.get(c.id);
    if (!p || p.stage !== "judged" || reviewIds.has(c.id) || p.stamp !== stampOf(c)) continue;
    const { overall, factors } = scoreFromVerdicts(p.requirements, r, weights, dimensions);
    if (overall === p.overall) continue;
    await db
      .update(profileMatchScores)
      .set({ overallScore: overall, factors })
      .where(
        and(
          eq(profileMatchScores.orgId, orgId),
          eq(profileMatchScores.requisitionId, requisitionId),
          eq(profileMatchScores.candidateId, c.id),
        ),
      );
  }
  const { spendCapRefusal } = await import("../ai-spend-cap");
  let judged = 0;
  let deferred = false;
  const queue = [...top];
  const worker = async () => {
    for (let it = queue.shift(); it; it = queue.shift()) {
      if (deferred || (await spendCapRefusal(orgId))) {
        deferred = true;
        return;
      }
      try {
        const j = await judgeCandidate(orgId, requisitionId, req, it.c, it.r, weights, dimensions);
        if (!j) continue;
        await db
          .update(profileMatchScores)
          .set({
            reviewStage: "judged",
            overallScore: j.overall,
            factors: j.factors,
            requirements: j.requirements,
            knockouts: j.knockouts,
            rationale: j.rationale,
            profileStamp: stampOf(it.c),
            judgedAt: new Date(),
          })
          .where(
            and(
              eq(profileMatchScores.orgId, orgId),
              eq(profileMatchScores.requisitionId, requisitionId),
              eq(profileMatchScores.candidateId, it.c.id),
            ),
          );
        current.set(it.c.id, j.overall);
        judged++;
      } catch (e) {
        log.warn("profile_match.judge_failed", {
          org_id: orgId,
          candidate_id: it.c.id,
          error: e as Error,
        });
      }
    }
  };
  await Promise.all(Array.from({ length: 3 }, worker));

  // Learn from misses: strong on review but ranked low by the keyword pass — the
  // words that CV uses are labels the thesaurus lacks (kept as suggestions).
  if (!deferred) {
    const rankOf = new Map(coarse.map(({ c }, i) => [c.id, i]));
    const misses = top
      .filter(({ c, r }) => {
        const o = current.get(c.id);
        return (
          o != null && o >= STRONG_FIT && ((rankOf.get(c.id) ?? 0) >= topK || !isLikelyMatch(r))
        );
      })
      .slice(0, MISS_LEARN_CAP);
    if (misses.length) {
      const known = new Map(expansions.map((e) => [e.requirement, e.terms]));
      const judgedRows = await db
        .select({
          candidateId: profileMatchScores.candidateId,
          requirements: profileMatchScores.requirements,
        })
        .from(profileMatchScores)
        .where(
          and(
            eq(profileMatchScores.orgId, orgId),
            eq(profileMatchScores.requisitionId, requisitionId),
            inArray(
              profileMatchScores.candidateId,
              misses.map(({ c }) => c.id),
            ),
          ),
        );
      const { learnFromMiss } = await import("../thesaurus/thesaurus.server");
      for (const row of judgedRows) {
        const c = misses.find((m) => m.c.id === row.candidateId)!.c;
        const met = row.requirements
          .filter((q) => (q.kind === "must" || q.kind === "nice") && q.verdict === "met")
          .map((q) => ({ requirement: q.requirement, passages: q.evidence.map((e) => e.passage) }));
        await learnFromMiss(orgId, requisitionId, c.cvLanguage ?? null, met, known).catch(
          (e: Error) => log.warn("profile_match.learn_failed", { org_id: orgId, error: e }),
        );
      }
    }
  }

  // More to review: what this batch left, or a reach that grew because the
  // stretch just reviewed still held a strong fit.
  const nextReach = reviewReach(rankedIds, current, topK, batch);
  const more = due.length > top.length || nextReach > reach;

  await db
    .update(profileMatchRuns)
    .set({
      reviewReach: nextReach,
      weightsStamp: weightsStamp(opts.weights ?? { ...rq, custom: rq.custom ?? [] }),
      // Still candidates to review: stay queued, the next tick continues.
      status: deferred || more ? "queued" : "idle",
      // Continuing goes to the back of the queue so other roles get their turn.
      ...(more && !deferred ? { requestedAt: new Date() } : {}),
      poolSize: pool.length,
      judged: sql`${profileMatchRuns.judged} + ${judged}`,
      lastRunAt: new Date(),
      lastError: deferred ? "spend_cap" : null,
      updatedAt: new Date(),
    })
    .where(eq(profileMatchRuns.requisitionId, requisitionId));
  return {
    status: deferred ? "deferred" : more ? "continuing" : "done",
    pool: pool.length,
    judged,
  };
}

/** Mark a requisition for (re)ranking on the next tick. */
export async function requestRequisitionMatch(orgId: string, requisitionId: string): Promise<void> {
  await db
    .insert(profileMatchRuns)
    .values({ requisitionId, orgId, status: "queued", requestedAt: new Date() })
    .onConflictDoUpdate({
      target: profileMatchRuns.requisitionId,
      set: { status: "queued", requestedAt: new Date(), updatedAt: new Date() },
    });
}

/** New evidence arrived for these organisations: re-rank their open, profiled requisitions. */
export async function queueMatchesForOrgs(orgIds: string[]): Promise<void> {
  if (!orgIds.length) return;
  await db.execute(sql`
    update profile_match_runs r set status = 'queued', requested_at = now(), updated_at = now()
    from requisitions q
    where q.id = r.requisition_id and q.status = 'approved'
      and r.org_id in (${sql.join(
        orgIds.map((o) => sql`${o}`),
        sql`, `,
      )})
      and r.status = 'idle'
  `);
}

/** Marks a requisition whose JD could not be read, so the tick does not retry it forever. */
export const PROFILE_EXTRACT_FAILED = "profile_extract_failed";

/** A JD's own text, or its sections joined when the JD was written field by field. */
export function jdText(jd: {
  title?: string | null;
  fullText: string | null;
  purpose: string | null;
  responsibilities: string | null;
  mustHave: string[];
  goodToHave: string[];
  qualifications: string | null;
}): string {
  if (jd.fullText && jd.fullText.trim().length >= 80) return jd.fullText;
  return [
    jd.title ? `Title: ${jd.title}` : "",
    jd.purpose ? `Purpose: ${jd.purpose}` : "",
    jd.responsibilities ? `Responsibilities: ${jd.responsibilities}` : "",
    jd.mustHave.length ? `Must have:\n- ${jd.mustHave.join("\n- ")}` : "",
    jd.goodToHave.length ? `Good to have:\n- ${jd.goodToHave.join("\n- ")}` : "",
    jd.qualifications ? `Qualifications: ${jd.qualifications}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Requisitions whose JD was written in the app (JD agent, a workflow, or by
 * hand) have no requirement profile — only bulk import made one — so they were
 * never ranked and never reached the pool-gaps read. Build the profile from the
 * latest approved JD (one gateway call each, a few per tick); the discovery
 * below then queues the ranking.
 */
export async function backfillRequirementProfiles(
  opts: { limit?: number; orgId?: string } = {},
): Promise<number> {
  const due = (await db.execute(sql`
    select distinct on (q.id) q.id as requisition_id, q.org_id, q.title, j.id as jd_id
    from requisitions q
    join job_descriptions j on j.requisition_id = q.id and j.org_id = q.org_id
    where q.status = 'approved' and j.status = 'approved'
      and not exists (select 1 from jd_requirement_profiles p where p.requisition_id = q.id)
      and not exists (
        select 1 from profile_match_runs r
        where r.requisition_id = q.id and r.last_error = ${PROFILE_EXTRACT_FAILED})
      ${opts.orgId ? sql`and q.org_id = ${opts.orgId}` : sql``}
    order by q.id, j.version desc
    limit ${opts.limit ?? 2}
  `)) as unknown as { rows?: DueRow[] } | DueRow[];
  type DueRow = { requisition_id: string; org_id: string; title: string; jd_id: string };
  const rows: DueRow[] = Array.isArray(due) ? due : (due.rows ?? []);
  const { extractRequirementProfile } = await import("@/lib/jd-import.server");
  let built = 0;
  for (const r of rows) {
    const [jd] = await db
      .select({
        fullText: jobDescriptions.fullText,
        purpose: jobDescriptions.purpose,
        responsibilities: jobDescriptions.responsibilities,
        mustHave: jobDescriptions.mustHave,
        goodToHave: jobDescriptions.goodToHave,
        qualifications: jobDescriptions.qualifications,
      })
      .from(jobDescriptions)
      .where(and(eq(jobDescriptions.id, r.jd_id), eq(jobDescriptions.orgId, r.org_id)))
      .limit(1);
    const text = jd ? jdText({ ...jd, title: r.title }) : "";
    const profile =
      text.trim().length >= 80 ? await extractRequirementProfile(r.org_id, text) : null;
    if (!profile) {
      await db
        .insert(profileMatchRuns)
        .values({
          requisitionId: r.requisition_id,
          orgId: r.org_id,
          status: "failed",
          lastError: PROFILE_EXTRACT_FAILED,
        })
        .onConflictDoUpdate({
          target: profileMatchRuns.requisitionId,
          set: { status: "failed", lastError: PROFILE_EXTRACT_FAILED, updatedAt: new Date() },
        });
      log.warn("profile_match.profile_extract_failed", {
        org_id: r.org_id,
        requisition_id: r.requisition_id,
      });
      continue;
    }
    const inserted = await db
      .insert(jdRequirementProfiles)
      .values({
        orgId: r.org_id,
        requisitionId: r.requisition_id,
        jobDescriptionId: r.jd_id,
        profile,
        roleFamily: profile.roleFamily,
        sector: profile.sector,
      })
      .onConflictDoNothing()
      .returning({ id: jdRequirementProfiles.id });
    if (inserted.length) {
      built += 1;
      // A run row may already exist (asked for before the profile was there): rank it now.
      await requestRequisitionMatch(r.org_id, r.requisition_id);
    }
  }
  return built;
}

/**
 * Tick: discover approved requisitions with a requirement profile that were
 * never ranked (bulk JD import creates these; JDs written in the app get one
 * from backfillRequirementProfiles), then run queued ones.
 */
export async function drainProfileMatches(
  opts: { limit?: number } = {},
): Promise<Record<string, number>> {
  const profiled = await backfillRequirementProfiles();
  await db.execute(sql`
    insert into profile_match_runs (requisition_id, org_id, status, requested_at)
    select distinct p.requisition_id, p.org_id, 'queued', now()
    from jd_requirement_profiles p
    join requisitions q on q.id = p.requisition_id and q.org_id = p.org_id
    where q.status = 'approved'
      and not exists (select 1 from profile_match_runs r where r.requisition_id = p.requisition_id)
    on conflict (requisition_id) do nothing
  `);
  const claimed = (await db.execute(sql`
    update profile_match_runs set status = 'running', updated_at = now()
    where requisition_id in (
      select requisition_id from profile_match_runs
      where (status = 'queued' or (status = 'running' and updated_at < now() - interval '20 minutes'))
        -- Hold ranking while the organisation is still importing or extracting
        -- evidence: ranking a half-filled pool is redone as soon as it grows.
        and not exists (
          select 1 from candidate_archive_imports m
          where m.org_id = profile_match_runs.org_id and m.status in ('staging', 'running'))
        and not exists (
          select 1 from candidate_cv_versions v
          where v.org_id = profile_match_runs.org_id
            and v.extraction_status in ('pending', 'running'))
      order by requested_at nulls last
      limit ${opts.limit ?? 2}
      for update skip locked
    )
    returning requisition_id, org_id
  `)) as unknown as { rows?: Row[] } | Row[];
  type Row = { requisition_id: string; org_id: string };
  const runs: Row[] = Array.isArray(claimed) ? claimed : (claimed.rows ?? []);
  const counts: Record<string, number> = { runs: runs.length, judged: 0, profiled };
  for (const r of runs) {
    try {
      const out = await runRequisitionMatch(r.org_id, r.requisition_id);
      counts["judged"]! += out.judged;
      counts[out.status] = (counts[out.status] ?? 0) + 1;
      if (out.status === "no_profile" || out.status === "not_approved")
        await db
          .update(profileMatchRuns)
          .set({
            status: "idle",
            // "no_profile" is kept so the Shortlists page can say why nothing was
            // ranked — unless the JD is known to be unreadable, which is the more
            // useful reason and keeps the backfill from re-extracting it. Not
            // approved is not stored: the page's own refusal says so, and a role
            // re-approved later must not carry a stale reason.
            ...(out.status === "no_profile"
              ? {
                  lastError: sql`case when ${profileMatchRuns.lastError} = ${PROFILE_EXTRACT_FAILED} then ${profileMatchRuns.lastError} else 'no_profile' end`,
                }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(profileMatchRuns.requisitionId, r.requisition_id));
    } catch (e) {
      log.warn("profile_match.run_failed", {
        org_id: r.org_id,
        requisition_id: r.requisition_id,
        error: e as Error,
      });
      await db
        .update(profileMatchRuns)
        .set({ status: "failed", lastError: "run_failed", updatedAt: new Date() })
        .where(eq(profileMatchRuns.requisitionId, r.requisition_id));
    }
  }
  return counts;
}
