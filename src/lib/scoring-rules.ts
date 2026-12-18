/**
 * Server-side scoring rules (Phase 4 of the scoring plan). Pure, so the server
 * functions, the background scorer and the tests all apply the same checks:
 *
 * - the weights of one scoring run total 100;
 * - a must-have the scorer found missing holds the candidate for a person;
 * - a recruiter override carries a reason;
 * - a closed requisition is never scored.
 */

/** Requisition status that stops all scoring. */
export const CLOSED_REQUISITION_MESSAGE =
  "This requisition is closed, so its candidates are no longer scored. Reopen it to score again.";

/** Weights are numbers between 0 and 100 that together make 100. */
export function matchWeightsProblem(
  weights: Record<string, number>,
  customWeights: readonly number[] = [],
): string | null {
  const vals = [...Object.values(weights), ...customWeights];
  if (vals.some((v) => !Number.isFinite(v) || v < 0 || v > 100))
    return "Each weight is a percentage between 0 and 100.";
  const total = vals.reduce((a, b) => a + b, 0);
  // Sliders hand over whole numbers; the half-point margin only forgives
  // floating-point dust, never a real gap.
  return Math.abs(total - 100) < 0.5
    ? null
    : `The weights add up to ${Math.round(total * 10) / 10}%; they must total 100%.`;
}

/** Risk-flag prefix the scorer writes for each must-have it found missing. */
export const MISSING_MUST_HAVE_FLAG = "Missing must-have";

/** Lower-case words, so "Spring-Boot" and "spring boot" read the same. */
function words(s: string): string {
  return s
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .map((w) => w.replace(/^\.+|\.+$/g, ""))
    .filter(Boolean)
    .join(" ");
}

/**
 * Accepted equivalents: each group names one skill. Matching through this
 * table is explicit — "K8s" is Kubernetes because the table says so, not
 * because of a substring guess. Keys are compared after words().
 */
const SKILL_ALIASES: readonly (readonly string[])[] = [
  ["kubernetes", "k8s", "eks", "aks", "gke"],
  ["javascript", "js", "ecmascript"],
  ["typescript", "ts"],
  ["postgresql", "postgres", "psql"],
  ["google cloud", "gcp", "google cloud platform"],
  ["amazon web services", "aws"],
  ["microsoft azure", "azure"],
  ["node.js", "nodejs", "node"],
  ["react", "react.js", "reactjs"],
  ["golang", "go"],
  ["c#", "csharp"],
  ["machine learning", "ml"],
];

const ALIAS_OF = new Map<string, string>();
for (const group of SKILL_ALIASES) for (const a of group) ALIAS_OF.set(words(a), words(group[0]!));

/** A phrase with every alias word group replaced by its canonical name ("aws lambda" → "amazon web services lambda"). */
function canonical(s: string): string {
  const w = words(s);
  const whole = ALIAS_OF.get(w);
  if (whole) return whole;
  return w
    .split(" ")
    .map((t) => ALIAS_OF.get(t) ?? t)
    .join(" ");
}

/**
 * Generic one-word stems that name a family, not a skill: as the shorter
 * term they never cover a longer must-have ("SQL" is not "SQL Server
 * Administration", "Java" is not "Java EE Architecture").
 */
const GENERIC_STEMS = new Set([
  "sql",
  "java",
  "python",
  "cloud",
  "data",
  "web",
  "server",
  "linux",
  "testing",
  "design",
  "security",
  "network",
  "database",
  "management",
  "c",
  "net",
]);

/**
 * Does the evidenced skill `have` cover the required skill `need`? Compared
 * as whole words after the alias table (SKILL_ALIASES — "K8s" is Kubernetes),
 * never as substrings ("Java" is never "JavaScript"):
 * - equal names cover;
 * - evidence that names the requirement inside a longer phrase covers it
 *   ("Kubernetes (EKS)" covers "Kubernetes", "SQL Server" covers "SQL");
 * - shorter evidence covers a longer requirement only when it opens it, adds
 *   at most one word and is a specific name, not a generic stem ("Spring"
 *   covers "Spring Boot"; "SQL" does not cover "SQL Server Administration").
 */
export function sameSkill(have: string, need: string): boolean {
  const h = canonical(have);
  const n = canonical(need);
  if (!h || !n) return false;
  if (h === n) return true;
  if (` ${h} `.includes(` ${n} `)) return true;
  if (!n.startsWith(`${h} `)) return false;
  if (GENERIC_STEMS.has(h)) return false;
  return n.split(" ").length - h.split(" ").length <= 1;
}

/**
 * The must-haves the CV does not evidence. A must-have counts as covered only
 * when the scorer's matched skills — which require evidence in the CV text —
 * include it. The candidate's own parsed skills list is not cover: a skill
 * merely listed (keyword stuffing) never clears the hold. Deterministic: the
 * decision to hold is made here, in code, from the lists — the model's
 * recommendation never decides it.
 */
export function missingMustHaves(
  mustHave: readonly string[],
  evidence: {
    /** Reported missing by the scorer; decides only when the matched list is empty (lost). */
    missing: readonly string[];
    matched: readonly string[];
    /** The scorer's skills score, used to tell a lost matched list from a CV with no evidence. */
    skillsScore?: number | null;
  },
): string[] {
  const out: string[] = [];
  // An empty matched list beside an empty missing list, or beside a good skills
  // score, means the scorer's reply lost that list (a broken or partial answer),
  // not that the CV evidences nothing: then only what the scorer reported
  // missing holds, instead of holding every candidate.
  const listLost =
    evidence.matched.length === 0 &&
    (evidence.missing.length === 0 || (evidence.skillsScore ?? 0) >= 60);
  for (const m of mustHave) {
    if (!m.trim()) continue;
    if (listLost) {
      if (evidence.missing.some((x) => sameSkill(x, m) || sameSkill(m, x))) out.push(m.trim());
      continue;
    }
    if (evidence.matched.some((c) => sameSkill(c, m))) continue;
    out.push(m.trim());
  }
  return [...new Set(out)];
}

/** The flag text for one missing must-have (starts with MISSING_MUST_HAVE_FLAG). */
export function missingMustHaveFlag(skill: string): string {
  return `${MISSING_MUST_HAVE_FLAG}: ${skill} — held for a person to decide`;
}

export function hasMissingMustHaveFlag(flags: readonly string[]): boolean {
  return flags.some((f) => f.startsWith(`${MISSING_MUST_HAVE_FLAG}:`));
}

/** Shortest override reason the server accepts. */
export const OVERRIDE_REASON_MIN = 10;

export function overrideReasonProblem(reason: string | null | undefined): string | null {
  const r = (reason ?? "").trim();
  if (r.length < OVERRIDE_REASON_MIN)
    return `Give a reason for the override (at least ${OVERRIDE_REASON_MIN} characters). It is kept on the audit trail.`;
  if (r.length > 1000) return "Keep the override reason under 1,000 characters.";
  return null;
}
