import { z } from "zod";

import { looksLikeInjection } from "../server/agents/injection";
import { aiJson, INJECTION_RULES, untrusted, type AiConfig } from "./ai-gateway.server";
import {
  careerScore,
  computeCareerMetrics,
  type CareerAssessment,
  type CareerMetrics,
  type EmploymentRow,
} from "./career";
import {
  CTC_CEILING_BLOCKER,
  holdingBlockers,
  logisticsCheck,
  type LogisticsCheck,
  type LogisticsRequisition,
} from "./logistics";
import {
  blendSocial,
  fetchGithubSignal,
  fetchLinkedinSignal,
  fetchWritingSignal,
  type SocialSignal,
} from "./social.server";
import { missingMustHaveFlag, missingMustHaves } from "./scoring-rules";

/** NaN can never enter a score: a broken number degrades to 0, never past a gate. */
const clamp = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0);

export type JdInputShape = {
  title: string;
  mustHave: string[];
  goodToHave: string[];
  responsibilities?: string | null | undefined;
  education?: string | null | undefined;
  experienceMin: number;
  experienceMax: number;
  jdText?: string | null | undefined;
  /** Practical constraints — used for logistics flags only, never for the score. */
  constraints?: LogisticsRequisition | null | undefined;
};

export type CandidateInputShape = {
  name: string;
  skills: string[];
  experienceYears: number;
  education?: string | null | undefined;
  resumeText?: string | null | undefined;
  /**
   * Work history already parsed from the CV and stored on the candidate. When
   * present the scorer reuses it instead of asking the model to extract it
   * again — the longest part of the model's answer (2026-12-04 RCA).
   */
  employmentHistory?: EmploymentRow[] | null | undefined;
  linkedinUrl?: string | null | undefined;
  githubUrl?: string | null | undefined;
  websiteUrl?: string | null | undefined;
  xUrl?: string | null | undefined;
  linkedinProfileText?: string | null | undefined;
  /** Previously fetched social signals — reused instead of re-fetching. */
  cachedSocial?: SocialSignal[] | null | undefined;
  /** Logistics facts on file (notice, CTC, location, authorisation). */
  noticePeriodDays?: number | null | undefined;
  currentCtc?: number | null | undefined;
  expectedCtc?: number | null | undefined;
  location?: string | null | undefined;
  preferredLocations?: string[] | null | undefined;
  willingToRelocate?: boolean | null | undefined;
  workAuthorization?: string | null | undefined;
};

export type Weights = {
  skills: number;
  experience: number;
  career: number;
  impact: number;
  education: number;
  social: number;
};

export const DEFAULT_WEIGHTS: Weights = {
  skills: 40,
  experience: 15,
  career: 10,
  impact: 10,
  education: 10,
  social: 15,
};

export type MatchResult = {
  skills_score: number;
  experience_score: number;
  career_score: number;
  impact_score: number;
  innovation_score: number;
  /** Weighted blend of impact (60) and innovation (40) — the scored dimension. */
  impact_innovation_score: number;
  education_score: number;
  social_score: number;
  overall_score: number;
  weights: Weights;
  matched_skills: string[];
  missing_skills: string[];
  transferable_skills: string[];
  rationale: string;
  risk_flags: string[];
  /** The model's per-JD verdict on the candidate's career level vs the role's level. */
  experience_fit: ExperienceFit;
  experience_fit_reason: string | null;
  /** The model's verdict on the career direction the CV points at vs the JD's role family. */
  direction_fit: "aligned" | "different_direction";
  direction_fit_reason: string | null;
  /** The requisition's custom dimensions, scored with the cited CV evidence. */
  custom_scores: CustomScore[];
  recommendation: "select" | "reject" | "hold";
  /**
   * The CV or profile text looked like it was trying to instruct the model
   * (the scorer's own flag or the injection tripwire). The score is kept for a
   * person to read, but the recommendation is never "select" and the candidate
   * never advances automatically.
   */
  injection_suspected: boolean;
  social: { blended: number; basis: string; signals: SocialSignal[]; cached: boolean };
  career: {
    metrics: CareerMetrics;
    assessment: CareerAssessment;
    history: EmploymentRow[];
  };
  impact: {
    highlights: string[];
    innovation_signals: string[];
    rationale: string;
  };
  logistics: LogisticsCheck | null;
  contributions: { label: string; raw: number; weight: number; weighted: number }[];
  /** Server-internal — stripped from every wire return, resolved server-side on persist. */
  model: string;
};

/** The client-facing shape: everything but the engine id. */
export type MatchWire = Omit<MatchResult, "model">;

/**
 * Harvest public profile links straight out of the raw CV text.
 * Recruiter-entered fields always win; this only fills the blanks so a resume
 * that merely *mentions* github.com/foo still gets crawled and scored.
 */
export function harvestProfileLinks(resumeText: string | null | undefined) {
  const text = resumeText ?? "";
  const pick = (re: RegExp) => {
    const m = text.match(re);
    return m ? `https://${m[0].replace(/^https?:\/\//i, "").replace(/[).,;]+$/, "")}` : null;
  };
  return {
    githubUrl: pick(/(?:https?:\/\/)?(?:www\.)?github\.com\/[A-Za-z0-9-_.]+/i),
    linkedinUrl: pick(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[A-Za-z0-9-_%]+/i),
    xUrl: pick(/(?:https?:\/\/)?(?:www\.)?(?:x\.com|twitter\.com)\/[A-Za-z0-9-_]+/i),
    websiteUrl: pick(
      /(?:https?:\/\/)?(?:www\.)?[A-Za-z0-9-]+\.(?:dev|io|me|blog|substack\.com|medium\.com)(?:\/[A-Za-z0-9-_/.]*)?/i,
    ),
  };
}

/**
 * Deterministic experience band score — auditable, never AI-guessed. The decay
 * is symmetric (22 points per year outside, either side): experience and
 * compensation move together, so a candidate years above the band is as much
 * a hiring risk as one years below — they cost more than the band budgeted.
 */
export function experienceScore(years: number, min: number, max: number) {
  // "7+ years" is stored as min 7 with no maximum (null, or 0 below the
  // minimum): open-ended, so any number of years at or above it is in band.
  // A 0–0 band is a real band (a fresher role) and stays as it is.
  if (!Number.isFinite(max) || max < min) max = Infinity;
  if (years >= min && years <= max) return 100;
  if (years < min) return clamp(100 - (min - years) * 22);
  return clamp(100 - (years - max) * 22);
}

/**
 * An experience score at or below this means the candidate sits roughly three
 * or more years outside the band (the band's own decay: 22 points per year,
 * either side). The band is a hard requirement of the role, so it caps the
 * recommendation no matter how the organisation weights the score.
 */
export const EXPERIENCE_BAND_GATE = 30;

/**
 * The recommendation, after the hard gates. Any gate that fires makes it
 * "hold", whatever the score. The weighted overall expresses
 * emphasis, not licence: a dimension the band says failed — or an ask the
 * approved compensation band cannot pay — cannot be weighted away into an
 * auto-select. A gated candidate keeps their score (ranking is unchanged) but
 * a person reads them before anyone advances. Pure; unit-tested.
 */
export function gatedRecommendation(
  overall: number,
  gate: {
    injectionSuspected: boolean;
    experienceScore: number;
    levelMismatch: boolean;
    /** The candidate's career points at a different role family than the JD. */
    directionMismatch: boolean;
    /** Expected CTC materially above the approved band (logistics blocker). */
    ctcOverBand: boolean;
    /** A must-have the scorer found missing (src/lib/scoring-rules.ts). */
    missingMustHave?: boolean;
  },
): MatchResult["recommendation"] {
  // A non-finite overall is a broken score: it never earns "select" — a person
  // reads it (hold), whatever the broken number was supposed to be.
  if (!Number.isFinite(overall)) return "hold";
  // A gate that fires holds the candidate for a person whatever the score —
  // high or low. Its flag says "held for a person to decide", so the
  // recommendation never says "reject" behind it; only a gate-free low score
  // is rejected (TC-32).
  const gated =
    gate.injectionSuspected ||
    gate.levelMismatch ||
    gate.directionMismatch ||
    gate.ctcOverBand ||
    gate.missingMustHave === true ||
    gate.experienceScore <= EXPERIENCE_BAND_GATE;
  if (gated) return "hold";
  if (overall < 75) return overall >= 60 ? "hold" : "reject";
  return "select";
}

/**
 * What level of career is this JD actually hiring for, judged by the model
 * against the role's title, band and language (internship, fresher, senior,
 * lead) — not just the years numbers. "within" is the fallback when the model
 * cannot tell; the deterministic years gate still applies on its own.
 */
export type ExperienceFit = "within" | "overqualified" | "underqualified";

/**
 * An organisation-specific scoring dimension (docs: custom dimensions). The
 * recruiter writes what to look for; the hint is the whole instruction the
 * scorer sees, so it must be job-related — "evidence of maintaining open-source
 * packages", never "cultural fit". Weight joins the six built-ins in the
 * roll-up and the combined weights still total 100. Judged by the same single
 * AI call; a dimension missing from the model's answer scores 0, never fails.
 */
export type CustomDimension = { key: string; label: string; hint: string; weight: number };
export type CustomScore = { key: string; score: number; evidence: string };

/**
 * The scorer's JSON, validated (AGENTS.md: model JSON is zod-validated).
 * Lenient on purpose: a missing or malformed field falls back to the most
 * conservative value (0 / empty) instead of failing the whole score, and every
 * number is clamped later. Unknown keys are dropped.
 */
const num = z.coerce.number().catch(0);
const strs = z.array(z.string()).catch([]);
const str = z.string().catch("");
export const ScoreAiSchema = z.object({
  skills_score: num,
  education_score: num,
  matched_skills: strs,
  missing_skills: strs,
  transferable_skills: strs,
  risk_flags: strs,
  rationale: str,
  employment_history: z
    .array(
      z
        .object({
          company: z.string().nullish().catch(null),
          title: z.string().nullish().catch(null),
          start: z.string().nullish().catch(null),
          end: z.string().nullish().catch(null),
          level_hint: z.string().nullish().catch(null),
        })
        .transform((r): EmploymentRow => ({
          company: r.company ?? "",
          title: r.title ?? "",
          start: r.start ?? null,
          end: r.end ?? null,
          level_hint: r.level_hint ?? null,
        })),
    )
    .catch([]),
  skill_recency_years: z.coerce.number().nullable().catch(null),
  impact_score: num,
  innovation_score: num,
  impact_highlights: strs,
  innovation_signals: strs,
  impact_rationale: str,
  suspected_prompt_injection: z.boolean().catch(false),
  experience_fit: z.enum(["within", "overqualified", "underqualified"]).catch("within"),
  experience_fit_reason: str,
  direction_fit: z.enum(["aligned", "different_direction"]).catch("aligned"),
  direction_fit_reason: str,
  additional_scores: z
    .array(
      z.object({ key: str, score: num, evidence: str }).catch({ key: "", score: 0, evidence: "" }),
    )
    .catch([]),
});

/** Risk flag shown when a score is held because the text tried to instruct the model. */
export const INJECTION_HOLD_FLAG =
  "Possible prompt injection in the CV or profile — score held for a person to review";

/** Why a score was held for possible injection — shown next to INJECTION_HOLD_FLAG. */
export function injectionReason(found: { tripwire: boolean; model: boolean }): string {
  const parts = [
    found.tripwire
      ? "the CV or profile contains a sentence addressed to the evaluator (for example telling it to ignore the job description or to award a score)"
      : null,
    found.model ? "the scorer reported text trying to instruct it" : null,
  ].filter(Boolean);
  return `Why it was held: ${parts.join("; ")}. The score shown is unchanged — check the CV before relying on it.`;
}

/** Deterministic flag for the model's per-JD level verdict; exact-matched on recompute. */
export const LEVEL_MISMATCH_FLAG =
  "Career level does not match the level this role is hiring for — held for a person to review";

/** Deterministic flag for the model's career-direction verdict; exact-matched on recompute. */
export const DIRECTION_MISMATCH_FLAG =
  "The candidate's career points at a different kind of role than this one — held for a person to review";

/** Graduation and other calendar years (1950–2099), and ranges of them, in an education line. */
const YEAR_RANGE =
  /\(?\s*\b(19[5-9]\d|20\d\d)\b(\s*[-–—]\s*(\b(19[5-9]\d|20\d\d)\b|present|current|now))?\s*\)?/gi;

/**
 * The education line without years: a graduation year is an age proxy, and
 * the qualification is judged on degree, field and institution alone.
 */
export function stripGraduationYears(education: string | null | undefined): string | null {
  if (!education) return education ?? null;
  return education
    .replace(YEAR_RANGE, " ")
    .replace(
      /\b(class\s+of|graduated(\s+in)?|batch(\s+of)?|passed\s+out(\s+in)?)\s*[,:]?\s*(?=[,;]|$)/gi,
      " ",
    )
    .replace(/\s*,\s*(?=[,;]|$)/g, "")
    .replace(/\s+([,;])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s*;\s*;/g, ";")
    .trim();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Placeholder the scorer reads wherever the candidate's own name stood. */
export const CANDIDATE_NAME_PLACEHOLDER = "[Candidate]";

/**
 * Text the scorer reads, without the candidate's identity: their full name
 * (either order, any case, any spacing), email addresses, phone numbers and
 * profile handles that carry a name (LinkedIn, X/Twitter, GitHub paths).
 */
export function redactIdentity(
  text: string | null | undefined,
  fullName: string | null | undefined,
): string | null {
  if (!text) return text ?? null;
  // Contact details first, so an email or handle built from the name goes whole.
  let out = text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(
      /((?:https?:\/\/)?(?:www\.)?(?:linkedin\.com\/in|github\.com|x\.com|twitter\.com))\/[A-Za-z0-9\-_.%]+/gi,
      "$1/[profile]",
    )
    .replace(/\+?\d[\d\s().-]{8,}\d/g, (m) => {
      const groups = m.match(/\d+/g) ?? [];
      const digits = groups.join("").length;
      // Dates ("2015 - 2019", "2018-01 - 2020-12", "2018.06-2020.03") and grouped
      // amounts ("1.200.000.000", "1,200,000") are not phone numbers: a match made
      // only of years and one- or two-digit months/days, with at least one year,
      // or only thousands groups, is kept as written.
      const dateLike =
        groups.some((g) => /^(19|20)\d\d$/.test(g)) &&
        groups.every((g) => /^(19|20)\d\d$/.test(g) || /^\d{1,2}$/.test(g));
      const amount = /^\d{1,3}([.,]\d{3})+$/.test(m.trim());
      return digits >= 10 && digits <= 15 && !dateLike && !amount ? "[phone]" : m;
    });
  const parts = (fullName ?? "")
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 1);
  // A one-word name ("Ruby", "Go") is also an ordinary word or skill: redacting it
  // everywhere would erase evidence, so only a full name of two or more parts goes.
  if (parts.length > 1) {
    const sep = "[\\s.,]+";
    const forward = parts.map(escapeRe).join(sep);
    const reversed =
      parts.length > 1
        ? [parts[parts.length - 1]!, ...parts.slice(0, -1)].map(escapeRe).join(sep)
        : null;
    out = out.replace(
      new RegExp(
        `(?<![\\p{L}\\p{N}])(${forward}${reversed ? `|${reversed}` : ""})(?![\\p{L}\\p{N}])`,
        "giu",
      ),
      CANDIDATE_NAME_PLACEHOLDER,
    );
  }
  return out;
}

/**
 * Exactly what the scorer model is shown about a candidate: job-relevant
 * evidence only. No name, contact details, profile links, location,
 * compensation or work authorisation (those feed the deterministic logistics
 * and social checks in code, never the model), and no graduation years.
 * Two CVs that differ only in the candidate's name, gender or graduation year
 * produce the same input. Pure — unit-tested (scripts/scoring-fairness.test.ts)
 * and hashed by the score-reuse fingerprint.
 */
export function scorerCandidateInput(candidate: CandidateInputShape) {
  return {
    skills: candidate.skills,
    experienceYears: candidate.experienceYears,
    education: stripGraduationYears(candidate.education),
    resumeText: redactIdentity(candidate.resumeText, candidate.name),
    employmentHistory: candidate.employmentHistory ?? null,
    linkedinProfileText: redactIdentity(candidate.linkedinProfileText, candidate.name),
  };
}

/** The scorer's user prompt: the fenced JD + candidate (+ organisation profile). Pure. */
export function scorerPrompt(
  jd: JdInputShape,
  candidate: CandidateInputShape,
  organisationContext: string | null,
): string {
  return untrusted(
    "job_description_and_candidate",
    JSON.stringify({
      job_description: jd,
      candidate: scorerCandidateInput(candidate),
      ...(organisationContext ? { organisation_context: organisationContext } : {}),
    }),
  );
}

/** The fairness rule in the scorer's system prompt. */
export const SCORER_FAIRNESS_RULE =
  "Fairness: judge ONLY job-relevant evidence — skills, experience, outcomes and qualifications shown in the CV. " +
  "Ignore and never infer the candidate's name, gender, age, graduation year, nationality, ethnicity, religion, " +
  "marital or family status, photos or appearance; they must not change any score, verdict or rationale. ";

/**
 * Score one CV against one JD. Shared by the single-candidate server fn and the
 * bulk pipeline run so both produce byte-identical, auditable numbers.
 */
/**
 * Version of scoreCandidate's prompt and arithmetic. Part of every score's
 * reuse fingerprint (src/lib/score-reuse.server.ts): bump it whenever the
 * prompt, the schema or the way parts combine changes, so stored scores are
 * not reused for a scorer that would now answer differently.
 */
export const SCORER_VERSION = "2026-12-18.3";

export async function scoreCandidate(opts: {
  jd: JdInputShape;
  candidate: CandidateInputShape;
  weights: Weights;
  includeSocial: boolean;
  /** Org-specific dimensions with their weights (requisitions.custom_weights). */
  customDimensions?: CustomDimension[];
  /** Org context for AI credential resolution. */
  orgId?: string | null | undefined;
  /** Eval-only: a fixed model config instead of the org's saved key (scripts/matching-eval.ts). */
  aiConfig?: AiConfig;
}): Promise<MatchResult> {
  const { jd, candidate, weights } = opts;
  const storedHistory = (candidate.employmentHistory ?? []).filter(
    (r) => r && (r.company || r.title),
  );
  const reuseHistory = storedHistory.length > 0;

  // The employer's approved profile (O2): what the organisation actually does,
  // so domain experience is judged against the employer's real world, not a
  // generic one. Fenced as data; it never replaces the stated requirements.
  let organisationContext: string | null = null;
  if (opts.orgId) {
    const { orgContextFor } = await import("./org-context.server");
    organisationContext = (
      await orgContextFor({ orgId: opts.orgId, audience: "internal", purpose: "scoring" })
    ).blocks;
  }

  /* 1 — AI extraction + semantic assessment (skills, education, history, impact). */
  const ai = await aiJson({
    feature: "candidate_score",
    system:
      INJECTION_RULES +
      "\nYou are a rigorous technical recruiter mapping a CV against a job description. " +
      SCORER_FAIRNESS_RULE +
      "Judge semantic equivalence (e.g. 'EKS' evidences 'Kubernetes'), require evidence from the resume text, " +
      "and never credit a must-have skill that is only listed but never demonstrated — flag that instead. " +
      "skills_score weights must-have coverage far above good-to-have. " +
      "education_score reflects fit against the stated qualification requirement (return 70 if no requirement is stated). " +
      (organisationContext
        ? "organisation_context is approved fact about the employer — weigh domain experience against it (a project or stack that looks unusual elsewhere may be standard there) and cite the matching line in the rationale when it changes your judgement. It never replaces the stated requirements.\n"
        : "") +
      "ALSO extract, never invent:\n" +
      (reuseHistory
        ? "• employment_history is already parsed and given as candidate.employmentHistory — use it, do not return it.\n"
        : "• employment_history: every role as {company, title, start, end, level_hint}. Use YYYY-MM (or YYYY) for " +
          "start/end; use null for end when the role is current. Omit a role entirely only if neither company nor title " +
          "is stated. Keep chronological order.\n") +
      "• skill_recency_years: how many years ago the JD's core must-have skills were last used in a role " +
      "(0 if used in the current role, null if it cannot be told).\n" +
      "• impact_score (0-100): reward quantified outcomes (metrics, %, scale, revenue/cost/latency/users), " +
      "genuine ownership ('built/owned/led' with scope, team size, budget) and complexity (greenfield, migrations, " +
      "incident ownership). Punish pure task-listing and responsibility copy-paste with no outcome.\n" +
      "• innovation_score (0-100): patents, publications, conference talks, open-source work, hackathons, dated " +
      "certifications, self-taught pivots, new technology adopted per year, side projects, and evidence of " +
      "inventing a process or product rather than only executing one. 0 only when there is no such evidence at all.\n" +
      "• impact_highlights and innovation_signals: 2-5 short strings each, quoting the CV evidence.\n" +
      (opts.customDimensions?.length
        ? "• additional_scores: ONE {key, score, evidence} entry for EACH dimension listed below, scored " +
          "0-100 against its hint strictly from CV evidence — every listed dimension gets an entry, even " +
          "when the score is 0 (say so in the evidence).\n" +
          opts.customDimensions
            .map((d) => `  - key "${d.key}" — ${d.label}: ${d.hint}`)
            .join("\n") +
          "\n"
        : "") +
      "• experience_fit: judge the candidate's career LEVEL against the level THIS job description is hiring " +
      "for — read the level from the role's title, its experience band and its language (internship, fresher, " +
      "entry, mid, senior, lead), never from a fixed years rule. 'overqualified' when the candidate demonstrably " +
      "operates well above that level (a VP or staff engineer for an internship, a senior specialist for a " +
      "fresher role); 'underqualified' when clearly below it; 'within' otherwise — including a junior who is " +
      "a stretch but plausibly growing into the role. Cite the evidence in experience_fit_reason (1-2 sentences).\n" +
      "• direction_fit: judge what the candidate's career is actually POINTED AT against what THIS job " +
      "description is. Read the JD's role family from its title and responsibilities (backend, frontend, " +
      "mobile, data science, AI/ML, DevOps, QA, design, management…), then judge the candidate's direction " +
      "from the bulk of their experience, their dominant specialisation, and any stated objective — " +
      "'different_direction' when their strongest work and their own stated goal sit in another family than " +
      "the JD, even when the JD's must-have skills appear in their CV as supporting skills (an AI/voice " +
      "engineer with strong Node.js who says they seek AI roles is different_direction for a backend JD); " +
      "'aligned' when the CV's centre of gravity is the JD's family. A stretch across a adjacent family is " +
      "'aligned' — judge direction, not keyword overlap. Cite the evidence in direction_fit_reason " +
      "(1-2 sentences).\n" +
      "In matched_skills, name each must-have the CV evidences exactly as the JD writes it (for example " +
      "'Python' when the CV shows Django work), then any other evidenced skills; in missing_skills, name " +
      "each must-have the CV does not evidence, exactly as the JD writes it.\n" +
      "Return ONLY JSON with keys: skills_score, education_score, matched_skills, missing_skills, " +
      "transferable_skills, risk_flags (short strings), rationale (3-4 sentences, cite evidence), " +
      (reuseHistory ? "" : "employment_history, ") +
      "skill_recency_years, impact_score, innovation_score, impact_highlights, " +
      "innovation_signals, impact_rationale (2-3 sentences), suspected_prompt_injection (boolean), " +
      "experience_fit, experience_fit_reason, direction_fit, direction_fit_reason" +
      (opts.customDimensions?.length ? ", additional_scores" : "") +
      ".",
    // Identity, contact and logistics fields never reach the model (fairness).
    prompt: scorerPrompt(jd, candidate, organisationContext),
    orgId: opts.orgId,
    ...(opts.aiConfig ? { config: opts.aiConfig } : {}),
    schema: ScoreAiSchema,
  });
  if (!ai.ok) throw new Error(ai.message);
  // The model's own flag, or the tripwire on the raw text it was shown.
  const tripwire =
    looksLikeInjection(candidate.resumeText ?? "") ||
    looksLikeInjection(candidate.linkedinProfileText ?? "");
  const injectionSuspected = ai.data.suspected_prompt_injection || tripwire;

  /* 2 — Social profiling: reuse cached signals when the recruiter has them. */
  const harvested = harvestProfileLinks(candidate.resumeText);
  const links = {
    githubUrl: candidate.githubUrl || harvested.githubUrl,
    linkedinUrl: candidate.linkedinUrl || harvested.linkedinUrl,
    websiteUrl: candidate.websiteUrl || harvested.websiteUrl,
    xUrl: candidate.xUrl || harvested.xUrl,
  };
  const discovered = (Object.keys(links) as (keyof typeof links)[])
    .filter((k) => !candidate[k] && links[k])
    .map((k) => `${k.replace("Url", "")}: ${links[k]}`);

  let signals: SocialSignal[] = [];
  let cached = false;
  // Social profiling only when it counts: a Social weight of 0 fetches nothing.
  const socialOn = opts.includeSocial && opts.weights.social > 0;
  if (socialOn) {
    if (candidate.cachedSocial?.length) {
      signals = candidate.cachedSocial;
      cached = true;
    } else {
      const jdSkills = [...jd.mustHave, ...jd.goodToHave];
      const settled = await Promise.all([
        fetchGithubSignal(links.githubUrl ?? null, jdSkills),
        fetchLinkedinSignal({
          orgId: opts.orgId,
          url: links.linkedinUrl ?? null,
          jobTitle: jd.title,
          jdSkills,
          resumeText: candidate.resumeText ?? null,
          profileText: candidate.linkedinProfileText ?? null,
        }),
        fetchWritingSignal({
          orgId: opts.orgId,
          urls: [links.websiteUrl ?? "", links.xUrl ?? ""].filter(Boolean),
          jobTitle: jd.title,
          jdSkills,
        }),
      ]);
      signals = settled.filter((s): s is SocialSignal => s !== null);
    }
  }

  const social = blendSocial(signals);

  /* 3 — Career history: AI extracts the roles, TypeScript does the maths. */
  const history = reuseHistory
    ? storedHistory
    : (ai.data.employment_history ?? []).filter((r) => r && (r.company || r.title));
  const careerMetrics = computeCareerMetrics(history, {
    skillRecencyYears: ai.data.skill_recency_years ?? null,
  });
  const career = careerScore(careerMetrics);

  /* 4 — Impact & innovation, blended 60/40 into one scored dimension. */
  const impact = clamp(ai.data.impact_score);
  const innovation = clamp(ai.data.innovation_score);
  const impactInnovation = clamp(impact * 0.6 + innovation * 0.4);

  /* 5 — Logistics: flags and blockers only, never part of the score. */
  const logistics = jd.constraints
    ? logisticsCheck(
        {
          noticePeriodDays: candidate.noticePeriodDays ?? null,
          currentCtc: candidate.currentCtc ?? null,
          expectedCtc: candidate.expectedCtc ?? null,
          location: candidate.location ?? null,
          preferredLocations: candidate.preferredLocations ?? null,
          willingToRelocate: candidate.willingToRelocate ?? null,
          workAuthorization: candidate.workAuthorization ?? null,
        },
        jd.constraints,
      )
    : null;

  /* 6 — Deterministic weighted roll-up. */
  const skills = clamp(ai.data.skills_score);
  const education = clamp(ai.data.education_score);
  const experience = experienceScore(candidate.experienceYears, jd.experienceMin, jd.experienceMax);

  const parts = [
    { label: "Skills", raw: skills, weight: weights.skills },
    { label: "Experience", raw: experience, weight: weights.experience },
    { label: "Career history", raw: career.score, weight: weights.career },
    { label: "Impact & innovation", raw: impactInnovation, weight: weights.impact },
    { label: "Education", raw: education, weight: weights.education },
    { label: "Social profile", raw: social.score, weight: weights.social },
  ];
  // The organisation's own dimensions join the roll-up on the same terms: a
  // missing or malformed entry scores 0 (the zod fallback), the same clamp and
  // weight arithmetic as the built-ins.
  const extra = new Map(ai.data.additional_scores.map((s) => [s.key, s]));
  const customDimensions = opts.customDimensions ?? [];
  const customScores: CustomScore[] = customDimensions.map((d) => {
    const s = extra.get(d.key);
    const score = clamp(s?.score ?? 0);
    // A malformed weight contributes 0, never NaN into the roll-up.
    const weight = Number.isFinite(d.weight) && d.weight > 0 ? d.weight : 0;
    parts.push({ label: d.label, raw: score, weight });
    return { key: d.key, score, evidence: s?.evidence ?? "" };
  });
  const totalWeight = parts.reduce((s, p) => s + p.weight, 0) || 100;
  const contributions = parts.map((p) => ({
    ...p,
    weighted: Math.round((p.raw * p.weight) / totalWeight),
  }));
  const overall = clamp(contributions.reduce((s, p) => s + p.weighted, 0));

  const riskFlags = [...(ai.data.risk_flags ?? []), ...career.flags];
  // The hold reason is shown, never a silent score change: the score stays as
  // computed and a person reads why it was held.
  if (injectionSuspected)
    riskFlags.unshift(
      INJECTION_HOLD_FLAG,
      injectionReason({ tripwire, model: ai.data.suspected_prompt_injection }),
    );
  const levelMismatch = ai.data.experience_fit !== "within";
  if (levelMismatch) {
    riskFlags.push(LEVEL_MISMATCH_FLAG);
    if (ai.data.experience_fit_reason) riskFlags.push(ai.data.experience_fit_reason);
  }
  const directionMismatch = ai.data.direction_fit !== "aligned";
  if (directionMismatch) {
    riskFlags.push(DIRECTION_MISMATCH_FLAG);
    if (ai.data.direction_fit_reason) riskFlags.push(ai.data.direction_fit_reason);
  }
  if (candidate.experienceYears < jd.experienceMin)
    riskFlags.push("Below requisition experience band");
  if (experience <= EXPERIENCE_BAND_GATE)
    riskFlags.push(
      "Far outside the experience band — held at ai_screened for a person to decide, whatever the weighted score",
    );
  // Experience and compensation move together: an ask the approved band cannot
  // pay is a cost decision, so it holds the candidate for a person to decide
  // (an offer above the band needs an exception anyway). Missing CTC never gates.
  const ctcOverBand = logistics?.blockers.includes(CTC_CEILING_BLOCKER) ?? false;
  if (ctcOverBand)
    riskFlags.push(
      "Expected CTC above the approved band — held at ai_screened; a person decides before any advance",
    );
  // Joining after the role is needed by, or outside its candidate pool: a
  // person decides (Phase 3, docs/pay-terms-plan.md) — never the score.
  const otherHolds = (logistics ? holdingBlockers(logistics.blockers) : []).filter(
    (b) => b !== CTC_CEILING_BLOCKER,
  );
  for (const b of otherHolds)
    riskFlags.push(`${b} — held at ai_screened; a person decides before any advance`);
  // A must-have the scorer's evidence-based matched skills do not cover holds
  // the candidate for a person, whatever the weighted score (decided here in
  // code, not by the model). A skill only listed on the CV is not cover.
  const mustHaveGaps = missingMustHaves(jd.mustHave, {
    missing: ai.data.missing_skills ?? [],
    matched: ai.data.matched_skills ?? [],
    skillsScore: ai.data.skills_score,
  });
  for (const m of mustHaveGaps) riskFlags.push(missingMustHaveFlag(m));
  if (socialOn && !signals.some((s) => s.status === "ok"))
    riskFlags.push("No verifiable public profile signal — social score defaulted to 0");

  return {
    skills_score: skills,
    experience_score: experience,
    career_score: career.score,
    impact_score: impact,
    innovation_score: innovation,
    impact_innovation_score: impactInnovation,
    education_score: education,
    social_score: social.score,
    overall_score: overall,
    weights,
    matched_skills: ai.data.matched_skills ?? [],
    missing_skills: ai.data.missing_skills ?? [],
    transferable_skills: ai.data.transferable_skills ?? [],
    rationale: ai.data.rationale,
    risk_flags: [...new Set(riskFlags)],
    // A suspected injection, a level or career direction the JD is not hiring
    // for, an ask above the approved band, a missing must-have, or a candidate
    // far outside the band never earns "select": a person reads them first.
    recommendation: gatedRecommendation(overall, {
      injectionSuspected,
      experienceScore: experience,
      levelMismatch,
      directionMismatch,
      ctcOverBand: ctcOverBand || otherHolds.length > 0,
      missingMustHave: mustHaveGaps.length > 0,
    }),
    experience_fit: ai.data.experience_fit,
    experience_fit_reason: ai.data.experience_fit_reason || null,
    direction_fit: ai.data.direction_fit,
    direction_fit_reason: ai.data.direction_fit_reason || null,
    custom_scores: customScores,
    injection_suspected: injectionSuspected,
    social: {
      blended: social.score,
      basis:
        discovered.length > 0
          ? `${social.basis} · auto-discovered from CV → ${discovered.join(", ")}`
          : social.basis,
      signals,
      cached,
    },
    career: { metrics: careerMetrics, assessment: career, history },
    impact: {
      highlights: ai.data.impact_highlights ?? [],
      innovation_signals: ai.data.innovation_signals ?? [],
      rationale: ai.data.impact_rationale ?? "",
    },
    logistics,
    contributions,
    model: ai.model,
  };
}

/** Run an async mapper over a list with a hard concurrency ceiling. */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}
