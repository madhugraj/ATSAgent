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

/** One phrase holds the other as whole words ("spring" in "spring boot"). */
function sameSkill(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  if (!x || !y) return false;
  return x === y || ` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `);
}

/**
 * The must-haves the scorer listed as missing and that neither its matched
 * skills nor the candidate's own skills cover. Deterministic: the decision to
 * hold is made here, in code, from the lists — the model's recommendation
 * never decides it.
 */
export function missingMustHaves(
  mustHave: readonly string[],
  evidence: {
    missing: readonly string[];
    matched: readonly string[];
    candidateSkills?: readonly string[] | null | undefined;
  },
): string[] {
  const covered = [...evidence.matched, ...(evidence.candidateSkills ?? [])];
  const out: string[] = [];
  for (const m of mustHave) {
    if (!m.trim()) continue;
    if (!evidence.missing.some((x) => sameSkill(x, m))) continue;
    if (covered.some((c) => sameSkill(c, m))) continue;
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
