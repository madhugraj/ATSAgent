/**
 * Years of experience, computed in code from the job list a CV parse extracted:
 * every job's start–end range (an open or "present" end runs to today), with
 * overlapping jobs counted once. Models agree on job dates far more than on a
 * free-hand total (Manning pilot: 97% vs 71–73%), and their own totals used
 * different rules (all work vs "relevant" work), so the total is never left to
 * the model. Null when no job has a usable start date — then the caller may fall
 * back to the model's figure.
 */
export type JobSpan = { start?: string | null | undefined; end?: string | null | undefined };

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
  // German / Spanish / French month openings that differ from English.
  ene: 1,
  abr: 4,
  ago: 8,
  dic: 12,
  mär: 3,
  mai: 5,
  okt: 10,
  dez: 12,
  janv: 1,
  févr: 2,
  avr: 4,
  juil: 7,
  août: 8,
  déc: 12,
};

const PRESENT =
  /present|current|now|today|ongoing|heute|aktuell|actual|presente|actualidad|aujourd/i;

/** First day of the month a date string names; `asEnd` puts a bare year at December. */
export function parseJobDate(
  raw: string | null | undefined,
  asEnd: boolean,
  now: Date,
): Date | null {
  if (!raw) return null;
  const t = String(raw).toLowerCase().trim();
  if (!t) return null;
  if (PRESENT.test(t)) return now;
  let m = t.match(/\b(\d{4})[-./](\d{1,2})\b/);
  if (m) return month(+m[1]!, +m[2]!);
  m = t.match(/\b(\d{1,2})[./](\d{1,2})[./](\d{4})\b/);
  if (m) return month(+m[3]!, +m[2]!);
  m = t.match(/\b(\d{1,2})[-./](\d{4})\b/);
  if (m) return month(+m[2]!, +m[1]!);
  m = t.match(/([a-zäéû]{3,5})[a-zäéû]*\.?\s*,?\s*(\d{4})/);
  if (m) {
    const mo = MONTHS[m[1]!] ?? MONTHS[m[1]!.slice(0, 3)];
    if (mo) return month(+m[2]!, mo);
  }
  m = t.match(/\b(19|20)(\d{2})\b/);
  if (m) return month(+`${m[1]}${m[2]}`, asEnd ? 12 : 1);
  return null;
}

function month(y: number, m: number): Date | null {
  if (y < 1950 || y > 2100 || m < 1 || m > 12) return null;
  return new Date(Date.UTC(y, m - 1, 1));
}

export function experienceFromJobs(
  jobs: JobSpan[] | null | undefined,
  now = new Date(),
): number | null {
  const spans: [number, number][] = [];
  for (const j of jobs ?? []) {
    const s = parseJobDate(j.start, false, now);
    if (!s) continue;
    // A job with a start and no end is still running.
    const e = parseJobDate(j.end, true, now) ?? now;
    // A month-only range ("03/2024–03/2024") is one month of work.
    const end = Math.min(e.getTime() + 31 * 864e5, now.getTime());
    if (end > s.getTime()) spans.push([s.getTime(), end]);
  }
  if (!spans.length) return null;
  spans.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [cs, ce] = spans[0]!;
  for (const [s, e] of spans.slice(1)) {
    if (s <= ce) ce = Math.max(ce, e);
    else {
      total += ce - cs;
      [cs, ce] = [s, e];
    }
  }
  total += ce - cs;
  return Math.round((total / (365.25 * 864e5)) * 10) / 10;
}
