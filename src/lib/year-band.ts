/**
 * A role's experience band as stored on a requisition: `experience_min` and
 * `experience_max` are both whole years and never null. "2+ years" is stored
 * as min 2 with a maximum below it (usually 0 — a JD that names only a
 * minimum), and means no upper limit. A 0–0 band is a real band (a fresher
 * role). Every label and band check reads it here, so a job post never says
 * "2–0 years" and no filter drops everyone above the minimum. The AI score
 * reads the same rule (experienceScore in src/lib/matching.server.ts).
 */

/** [min, max] in years; max is Infinity when the band has no upper limit. */
export function yearBand(min: number, max: number): [number, number] {
  const lo = Number.isFinite(min) ? min : 0;
  return [lo, Number.isFinite(max) && max >= lo ? max : Infinity];
}

/** The candidate's years sit inside the role's band. */
export function inYearBand(years: number, min: number, max: number): boolean {
  const [lo, hi] = yearBand(min, max);
  return years >= lo && years <= hi;
}

/** "4–8", "2+" or "5" (no unit). */
export function yearBandText(min: number, max: number): string {
  const [lo, hi] = yearBand(min, max);
  if (hi === Infinity) return `${lo}+`;
  return lo === hi ? `${lo}` : `${lo}–${hi}`;
}

/** "4–8 years", "2+ years", "1 year" — or with unit "yrs". */
export function yearBandLabel(min: number, max: number, unit: "years" | "yrs" = "years"): string {
  const text = yearBandText(min, max);
  return unit === "years" && text === "1" ? "1 year" : `${text} ${unit}`;
}
