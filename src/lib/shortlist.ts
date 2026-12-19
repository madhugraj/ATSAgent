/**
 * Deterministic, zero-cost pre-ranking of the talent pool against a JD.
 * Used to suggest who to pull into a requisition BEFORE spending AI calls;
 * the real scoring still runs through the AI matching pipeline.
 */
import { inYearBand } from "@/lib/year-band";
import type { Candidate, Requisition } from "@/lib/data";

/** Words as skills are written: c++, c#, .net and node.js stay whole. */
const tokens = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .map((w) => w.replace(/\.+$/, ""))
    .filter(Boolean);

/** The same words with dotted names split ("Node.js" → node js, "ASP.NET" → asp net). */
const parts = (words: string[]) =>
  words.flatMap((w) => (w.includes(".") ? w.split(".").filter(Boolean) : [w]));

function inOrder(words: string[], want: string[]): boolean {
  if (!want.length) return false;
  const joined = want.join("");
  for (let i = 0; i < words.length; i++) {
    if (words[i] === joined) return true;
    if (want.every((w, j) => words[i + j] === w)) return true;
  }
  return false;
}

/**
 * The skill appears as whole words ("java" is not "javascript"), or written
 * as one word ("Spring Boot" in a CV that says SpringBoot). Dotted names match
 * whole or by their parts: Node matches Node.js, .NET matches ASP.NET, and
 * "Java.Worked" (no space after a full stop) still mentions Java.
 */
export function mentionsSkill(words: string[], skill: string): boolean {
  const want = tokens(skill);
  return inOrder(words, want) || inOrder(parts(words), parts(want));
}

export type PoolRank = {
  candidate: Candidate;
  /** 0-100 cheap overlap score. */
  fit: number;
  mustHits: string[];
  mustMisses: string[];
  goodHits: string[];
  experienceOk: boolean;
  locationOk: boolean;
};

export function rankPool(
  candidates: Candidate[],
  req: Pick<
    Requisition,
    "must_have_skills" | "good_to_have_skills" | "experience_min" | "experience_max" | "location"
  >,
): PoolRank[] {
  const must = (req.must_have_skills ?? []).filter(Boolean);
  const good = (req.good_to_have_skills ?? []).filter(Boolean);
  const reqLocations = (req.location ?? "")
    .split(/[|,]/)
    .map((s) => s.trim())
    .filter(Boolean);

  return candidates
    .map((c) => {
      const words = tokens([...(c.skills ?? []), c.resume_text ?? ""].join(" \n "));
      const has = (skill: string) => mentionsSkill(words, skill);

      const mustHits = must.filter(has);
      const mustMisses = must.filter((s) => !has(s));
      const goodHits = good.filter(has);

      const mustPart = must.length ? (mustHits.length / must.length) * 70 : 55;
      const goodPart = good.length ? (goodHits.length / good.length) * 15 : 10;

      const years = Number(c.experience_years) || 0;
      const experienceOk = inYearBand(years, req.experience_min, req.experience_max);
      const expPart = experienceOk
        ? 15
        : years < req.experience_min
          ? Math.max(0, 15 - (req.experience_min - years) * 4)
          : 8;

      const locationOk =
        reqLocations.length === 0 ||
        reqLocations.some((l) => (c.location ?? "").toLowerCase().includes(l.toLowerCase()));

      const fit = Math.round(Math.max(0, Math.min(100, mustPart + goodPart + expPart)));

      return { candidate: c, fit, mustHits, mustMisses, goodHits, experienceOk, locationOk };
    })
    .sort((a, b) => b.fit - a.fit);
}

/** Run an async mapper over a list with a hard concurrency ceiling. */
export async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Requisition statuses that mean the role is not approved yet. */
const NOT_YET_APPROVED: Record<string, string> = {
  draft: "a draft",
  pending_dh: "waiting for the department head's approval",
  pending_hr: "waiting for the HR head's approval",
  pending_cbo: "waiting for the CBO's approval",
  rejected: "rejected",
  on_hold: "on hold",
  closed: "closed",
};

/** Only an approved requisition is ranked against the pool. */
export function isRankable(status: string | null | undefined): boolean {
  return status === "approved";
}

/** Why Re-rank is refused for this requisition, or null when it may run. */
export function rerankRefusal(status: string | null | undefined): string | null {
  if (isRankable(status)) return null;
  const what = NOT_YET_APPROVED[status ?? ""] ?? "not approved";
  return status === "closed" || status === "rejected"
    ? `Only approved requisitions are ranked, and this one is ${what}.`
    : `Only approved requisitions are ranked. This one is ${what}, so it is not ranked yet; it is ranked once it is approved.`;
}

/**
 * Why the last pool ranking produced nothing, in words a recruiter can act on,
 * from the run's stored code (profile_match_runs.last_error); null when there
 * is nothing to explain.
 */
export function rankingProblem(code: string | null | undefined): string | null {
  switch (code) {
    case null:
    case undefined:
    case "":
      return null;
    case "no_profile":
      return "This role has no requirement profile to rank the pool against. Import its job description (JD import) or draft one on the requisition, then Re-rank.";
    case "not_approved":
      // The page's own refusal explains an unapproved role; a stored value can
      // only be stale (the role was approved again since).
      return null;
    case "profile_extract_failed":
      return "The job description could not be read into requirements. Check the JD on the requisition, then Re-rank.";
    case "spend_cap":
      return "Ranking paused: the organisation's monthly AI spend cap was reached. It resumes when the cap allows.";
    default:
      return "The last ranking failed. Try Re-rank again; if it keeps failing, tell your administrator.";
  }
}

/**
 * The reason to add to a bulk run's "N failed" message: the one reason when
 * every failure shares it, else the most common one with its count.
 */
export function failureReasonNote(reasons: string[]): string {
  const counts = new Map<string, number>();
  for (const r of reasons) if (r) counts.set(r, (counts.get(r) ?? 0) + 1);
  if (!counts.size) return "";
  const [top, n] = [...counts].sort((a, b) => b[1] - a[1])[0]!;
  const why = top.replace(/[.\s]+$/, "");
  return counts.size === 1 ? ` Reason: ${why}.` : ` Most common reason (${n}): ${why}.`;
}

/** The label a list shows for a role that has no ranking yet. */
export function notRankedLabel(status: string | null | undefined): string {
  if (isRankable(status)) return "not ranked yet";
  return status === "closed" || status === "rejected"
    ? "not ranked · role closed"
    : "not ranked yet · ranked once approved";
}

/** A hold on a shortlist card needs a reason a colleague can act on. */
export const HOLD_REASON_MIN = 10;

/** Why a shortlist decision cannot be saved (a hold without a real reason), or null. */
export function holdReasonRefusal(decision: string, note: string | null | undefined) {
  if (decision !== "held") return null;
  return (note ?? "").trim().length >= HOLD_REASON_MIN
    ? null
    : `Say why this person is on hold (at least ${HOLD_REASON_MIN} characters).`;
}

/**
 * A custom minimum score typed on the Shortlists page: a whole number 0–100.
 * Returns the number, or the message to show.
 */
export function parseScoreFloor(
  raw: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const t = raw.trim();
  if (!t) return { ok: false, error: "Type a minimum score from 0 to 100." };
  if (!/^-?\d+$/.test(t)) return { ok: false, error: "Use a whole number from 0 to 100." };
  const n = Number(t);
  if (n < 0 || n > 100) return { ok: false, error: "The minimum score must be from 0 to 100." };
  return { ok: true, value: n };
}
