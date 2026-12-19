/**
 * Talent pool table: row building and filtering, shared by the server (which
 * filters and pages the pool) and the browser (views, labels, dossier gaps).
 * Pure — no database or network access.
 */
import { z } from "zod";

import type { Application, Candidate, CandidateVerification, MatchScore } from "@/lib/data";
import { duplicateIndex, findDuplicateGroups, freshness } from "@/lib/dedupe";
import { sourceLabel } from "@/lib/job-channels";
import { canonical, stalledDays, STAGE_LABEL, type Stage } from "@/lib/lifecycle";

export const SAVED_VIEWS = [
  { id: "all", label: "All" },
  { id: "new", label: "New this week" },
  { id: "screening", label: "In screening" },
  { id: "interview", label: "In interview" },
  { id: "offer", label: "Offer stage" },
  { id: "joined", label: "Joined" },
  { id: "closed", label: "Closed / rejected" },
  { id: "reserve", label: "Reserve & on hold" },
  { id: "unpooled", label: "Not in any pipeline" },
  { id: "stalled", label: "Stalled" },
  { id: "flagged", label: "Authenticity flags" },
  { id: "incomplete", label: "Incomplete parsing" },
  { id: "duplicates", label: "Possible duplicates" },
  { id: "stale", label: "Stale CVs (1yr+)" },
  { id: "role_only", label: "Role-only CVs" },
] as const;

export type ViewId = (typeof SAVED_VIEWS)[number]["id"];
const VIEW_IDS = SAVED_VIEWS.map((v) => v.id) as [ViewId, ...ViewId[]];

const VIEW_STAGES: Partial<Record<ViewId, Stage[]>> = {
  screening: ["sourced", "applied", "ai_screened", "shortlisted"],
  interview: ["l1", "l2", "l3"],
  offer: ["offer_pending", "offer_released", "offer_accepted", "joining_deferred"],
  joined: ["joined"],
  closed: ["rejected", "withdrawn", "offer_declined", "no_show"],
  reserve: ["reserve", "on_hold"],
};

export const EXP_BANDS = [
  { id: "all", label: "Any experience" },
  { id: "0-2", label: "0–2 yrs" },
  { id: "3-5", label: "3–5 yrs" },
  { id: "6-9", label: "6–9 yrs" },
  { id: "10-14", label: "10–14 yrs" },
  { id: "15-60", label: "15+ yrs" },
];

/** Experience bucket used for the Excel-style column filter. */
export function expBucket(years: number) {
  if (years <= 2) return "0–2 yrs";
  if (years <= 5) return "3–5 yrs";
  if (years <= 10) return "6–10 yrs";
  return "10+ yrs";
}

/** A pool-list candidate: slim row; `employment_history_count` stands in for the history. */
export type PoolCandidate = Candidate & { employment_history_count?: number };

/** What the CV parser could not fill in — surfaced so nobody schedules blind. */
export function gaps(c: PoolCandidate) {
  const out: string[] = [];
  if (!c.email?.trim()) out.push("email");
  if (!c.phone?.trim()) out.push("phone");
  if (!c.location?.trim()) out.push("location");
  if (!c.skills?.length) out.push("skills");
  if (!Number(c.experience_years)) out.push("experience");
  if (!c.education?.trim()) out.push("education");
  if (!c.current_employer?.trim()) out.push("employer");
  if (!c.resume_text?.trim()) out.push("resume text");
  const history = Array.isArray(c.employment_history)
    ? c.employment_history.length
    : (c.employment_history_count ?? 0);
  if (!history) out.push("work history");
  return out;
}

export const poolFiltersSchema = z.object({
  q: z.string().max(200).default(""),
  view: z.enum(VIEW_IDS).default("all"),
  source: z.string().max(100).default("all"),
  owner: z.enum(["all", "mine", "unassigned"]).default("all"),
  requisitionId: z.string().max(64).default("all"),
  minScore: z.number().min(0).max(100).default(0),
  expBand: z.string().max(10).default("all"),
  fSource: z.array(z.string().max(200)).max(200).default([]),
  fEmployer: z.array(z.string().max(200)).max(500).default([]),
  fExp: z.array(z.string().max(50)).max(20).default([]),
  fStage: z.array(z.string().max(100)).max(50).default([]),
});
export type PoolFilters = z.infer<typeof poolFiltersSchema>;

/** Authenticity fields the pool list and dossier show. */
export type PoolVerification = Pick<
  CandidateVerification,
  "authenticity_score" | "red_flags" | "summary"
>;

export type PoolRow = {
  candidate: PoolCandidate;
  apps: Application[];
  primary: Application | null;
  stage: Stage | null;
  /**
   * Best match score: the highest latest pipeline score across the person's
   * roles (the pool is not role-specific). The filter reads this same number.
   */
  score: number | null;
  /** The role the best match score came from ("Title (CODE)"), or null. */
  scoreRole: string | null;
  stalled: number | null;
  verification: PoolVerification | null;
  dup: { confidence: string; reasons: string[]; count: number } | null;
};

const STAGE_ORDER = [
  "joined",
  "offer_accepted",
  "offer_released",
  "offer_pending",
  "l3",
  "l2",
  "l1",
  "shortlisted",
  "ai_screened",
  "applied",
  "sourced",
  "joining_deferred",
  "on_hold",
  "reserve",
  "offer_declined",
  "no_show",
  "withdrawn",
  "rejected",
];
const stageRank = (s: string) => {
  const i = STAGE_ORDER.indexOf(canonical(s as Stage));
  return i === -1 ? STAGE_ORDER.length : i;
};

const stageLabelOf = (r: PoolRow) =>
  r.stage ? STAGE_LABEL[canonical(r.stage)] : "Not in pipeline";
const employerOf = (c: PoolCandidate) => (c.current_employer ?? "").trim() || "Unknown";

/**
 * One row per candidate. The "primary" application is the most advanced
 * pipeline the candidate sits in; the score is the best latest score across
 * their applications, with the role it came from.
 */
export function buildPoolRows(input: {
  candidates: PoolCandidate[];
  applications: Application[];
  scores: MatchScore[];
  verifications: CandidateVerification[];
  /** Role names for "best match score … for <role>". */
  roles?: { id: string; title: string; code: string }[];
}): PoolRow[] {
  const roleName = new Map((input.roles ?? []).map((r) => [r.id, `${r.title} (${r.code})`]));
  const latestScore = new Map<string, number>();
  for (const s of input.scores)
    if (!latestScore.has(s.application_id)) latestScore.set(s.application_id, s.overall_score);
  const latestVerif = new Map<string, PoolVerification>();
  for (const v of input.verifications)
    if (!latestVerif.has(v.candidate_id))
      latestVerif.set(v.candidate_id, {
        authenticity_score: v.authenticity_score,
        red_flags: v.red_flags,
        summary: v.summary,
      });
  const dupMap = duplicateIndex(findDuplicateGroups(input.candidates));
  const byCandidate = new Map<string, Application[]>();
  for (const a of input.applications) {
    const list = byCandidate.get(a.candidate_id) ?? [];
    list.push(a);
    byCandidate.set(a.candidate_id, list);
  }

  return input.candidates.map((c) => {
    const list = (byCandidate.get(c.id) ?? [])
      .slice()
      .sort((a, b) => stageRank(a.stage) - stageRank(b.stage));
    const primary = list[0] ?? null;
    let best: number | null = null;
    let bestApp: Application | null = null;
    for (const a of list) {
      const s = latestScore.get(a.id);
      if (s !== undefined && (best === null || s > best)) {
        best = s;
        bestApp = a;
      }
    }
    const g = dupMap.get(c.id);
    return {
      candidate: c,
      apps: list,
      primary,
      stage: primary ? (primary.stage as Stage) : null,
      score: best,
      scoreRole: bestApp ? (roleName.get(bestApp.requisition_id) ?? null) : null,
      stalled: primary ? stalledDays(primary.stage as Stage, primary.last_activity_at) : null,
      verification: latestVerif.get(c.id) ?? null,
      dup: g
        ? { confidence: g.confidence, reasons: [...g.reasons], count: g.members.length }
        : null,
    };
  });
}

/** Distinct values per filterable column, built from the whole pool. */
export function poolColumnOptions(rows: PoolRow[]) {
  const sources = new Set<string>();
  const employers = new Set<string>();
  const exps = new Set<string>();
  const stages = new Set<string>();
  const rawSources = new Set<string>();
  for (const r of rows) {
    rawSources.add(r.candidate.source);
    sources.add(sourceLabel(r.candidate.source));
    employers.add(employerOf(r.candidate));
    exps.add(expBucket(Number(r.candidate.experience_years) || 0));
    stages.add(stageLabelOf(r));
  }
  const sort = (s: Set<string>) => Array.from(s).sort((a, b) => a.localeCompare(b));
  return {
    rawSources: [...rawSources].sort(),
    sources: sort(sources),
    employers: sort(employers),
    exps: sort(exps),
    stages: sort(stages),
  };
}

/**
 * How the server read the search box (src/lib/pool.functions.ts thesaurusHits):
 * one phrase by thesaurus and meaning, or a boolean query.
 */
export type TextMode = "semantic" | "boolean";

/** Lower-case words of a text, split on anything that is not a letter or digit. */
export function wordsOf(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  // c++, c#, .net and node.js stay one word; a sentence's full stop does not
  // join the word ("Pune." is "pune").
  const push = () => {
    const w = cur.replace(/\.+$/, "");
    if (w && w !== "+" && w !== "#") out.push(w);
    cur = "";
  };
  const s = text.toLowerCase();
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const letter = ch.toUpperCase() !== ch.toLowerCase() || (ch >= "0" && ch <= "9");
    const next = s[i + 1] ?? "";
    const nextLetter = next.toUpperCase() !== next.toLowerCase() || (next >= "0" && next <= "9");
    if (letter) cur += ch;
    else if ((ch === "+" || ch === "#") && cur) cur += ch;
    else if (ch === "." && nextLetter) cur += ch;
    else push();
  }
  push();
  return out;
}

/** The query's words appear together, in order, in the text ("RAN" never finds "Frank"). */
export function hasWords(text: string | null | undefined, query: string[]): boolean {
  if (!text || !query.length) return false;
  const w = wordsOf(text);
  for (let i = 0; i + query.length <= w.length; i++)
    if (query.every((q, j) => w[i + j] === q)) return true;
  return false;
}

/** Every query word starts some word of the name, in order ("sri ra" → Srinivas Rao). */
export function namePrefix(name: string | null | undefined, query: string[]): boolean {
  if (!name || !query.length) return false;
  const w = wordsOf(name);
  for (let i = 0; i + query.length <= w.length; i++)
    if (query.every((q, j) => w[i + j]!.startsWith(q))) return true;
  return false;
}

export function filterPoolRows(
  rows: PoolRow[],
  f: PoolFilters,
  ctx: {
    userId: string;
    now?: number;
    textIds?: Set<string> | undefined;
    /** Defaults to "semantic" when textIds is given. */
    textMode?: TextMode | undefined;
  },
): PoolRow[] {
  const t = f.q.toLowerCase().trim();
  // Nothing found by thesaurus or meaning ("Mau" for Mauro): the plain field
  // lookup below, partial names included.
  const mode =
    ctx.textIds && (ctx.textMode === "boolean" || ctx.textIds.size > 0)
      ? (ctx.textMode ?? "semantic")
      : null;
  const qWords = wordsOf(t);
  // Names, employer, location and education match as whole words; the CV and
  // skills were read by thesaurus and meaning on the server.
  const fieldWords = (c: PoolCandidate) =>
    hasWords(c.full_name, qWords) ||
    // The start of a name ("Sri" for Srinivas) still finds the person when a
    // CV elsewhere has the word "Sri" and the search ran by meaning.
    namePrefix(c.full_name, qWords) ||
    // A skill on the profile counts even before the CV has been read into the
    // search index (a manual add, an extraction still queued), as Aditi counts it.
    (c.skills ?? []).some((s) => hasWords(s, qWords)) ||
    hasWords(c.current_employer, qWords) ||
    hasWords(c.location, qWords) ||
    hasWords(c.education, qWords) ||
    (t.includes("@") && (c.email ?? "").toLowerCase().includes(t));
  const weekAgo = (ctx.now ?? Date.now()) - 7 * 86_400_000;
  const fSource = new Set(f.fSource);
  const fEmployer = new Set(f.fEmployer);
  const fExp = new Set(f.fExp);
  const fStage = new Set(f.fStage);

  // A candidate's exact name or CV number ("MGCV 103") opens that candidate
  // only, not every name it is a prefix of (MGCV 1030, 1031…).
  const squash = (v: string) => v.toLowerCase().replace(/\s+/g, "");
  const exact = t
    ? new Set(
        rows.filter((r) => squash(r.candidate.full_name) === squash(t)).map((r) => r.candidate.id),
      )
    : null;

  return rows.filter((r) => {
    const c = r.candidate;
    if (exact?.size) {
      if (!exact.has(c.id)) return false;
    } else if (mode === "boolean" && ctx.textIds) {
      if (!ctx.textIds.has(c.id)) return false;
    } else if (mode === "semantic" && ctx.textIds) {
      if (!(ctx.textIds.has(c.id) || fieldWords(c))) return false;
    } else if (t) {
      const hit =
        c.full_name.toLowerCase().includes(t) ||
        (c.email ?? "").toLowerCase().includes(t) ||
        (c.phone ?? "").toLowerCase().includes(t) ||
        (c.current_employer ?? "").toLowerCase().includes(t) ||
        (c.education ?? "").toLowerCase().includes(t) ||
        (c.location ?? "").toLowerCase().includes(t) ||
        (c.skills ?? []).some((s) => s.toLowerCase().includes(t));
      if (!hit) return false;
    }
    if (f.source !== "all" && c.source !== f.source) return false;
    if (f.owner === "mine" && c.owner_id !== ctx.userId) return false;
    if (f.owner === "unassigned" && c.owner_id) return false;
    if (f.requisitionId !== "all" && !r.apps.some((a) => a.requisition_id === f.requisitionId))
      return false;
    if (fSource.size > 0 && !fSource.has(sourceLabel(c.source))) return false;
    if (fEmployer.size > 0 && !fEmployer.has(employerOf(c))) return false;
    if (fExp.size > 0 && !fExp.has(expBucket(Number(c.experience_years) || 0))) return false;
    if (fStage.size > 0 && !fStage.has(stageLabelOf(r))) return false;
    if (f.minScore > 0 && (r.score ?? 0) < f.minScore) return false;
    if (f.expBand !== "all") {
      const y = Number(c.experience_years) || 0;
      const [lo, hi] = f.expBand.split("-").map(Number) as [number, number];
      if (y < lo || y > hi) return false;
    }

    const stages = VIEW_STAGES[f.view];
    if (stages) return r.stage ? stages.includes(canonical(r.stage)) : false;
    if (f.view === "new") return new Date(c.created_at).getTime() >= weekAgo;
    if (f.view === "unpooled") return r.apps.length === 0;
    if (f.view === "stalled") return r.stalled !== null;
    if (f.view === "incomplete") return gaps(c).length > 0;
    if (f.view === "duplicates") return r.dup !== null;
    if (f.view === "stale") return freshness(c).tier === "stale";
    // A portal's terms limit these CVs to the role they came for; Aditi and
    // matching for other roles leave them out.
    if (f.view === "role_only") return c.pool_use === "role_only";
    if (f.view === "flagged") {
      const v = r.verification;
      return !!v && (v.authenticity_score < 60 || (v.red_flags ?? []).length > 0);
    }
    return true;
  });
}

/**
 * Order search results by relevance (stable, so equal people keep the pool's
 * own order): the person whose name is the query first, then names that hold
 * the query's words, then how closely each CV answers the query (thesaurus and
 * meaning, src/server/thesaurus/pool-search.server.ts), then the rest the
 * field lookup found (employer, place, education). Without a query the rows
 * come back as they were.
 */
export function rankPoolRows(
  rows: PoolRow[],
  q: string,
  relevance: ReadonlyMap<string, number> | undefined,
): PoolRow[] {
  const t = q.toLowerCase().trim();
  if (!t) return rows;
  const qWords = wordsOf(t);
  const squashed = t.replace(/\s+/g, "");
  const score = (r: PoolRow) => {
    const c = r.candidate;
    if (c.full_name.toLowerCase().replace(/\s+/g, "") === squashed) return 1_000;
    const cv = relevance?.get(c.id) ?? 0;
    return (hasWords(c.full_name, qWords) ? 100 : 0) + cv;
  };
  return rows
    .map((r, i) => ({ r, i, s: score(r) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.r);
}
