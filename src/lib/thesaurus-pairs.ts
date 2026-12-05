/**
 * Abbreviation pairs written in documents — "Radio Access Network (RAN)" or
 * "RAN (Radio Access Network)". Pure and deterministic: no AI guessing. A pair
 * is kept only when the abbreviation's letters are the initials of the words,
 * so "Frankfurt am Main (DE)" or "Advanced level (C1)" are dropped.
 */
export type Pair = { abbr: string; long: string };

const STOP = new Set([
  "of",
  "and",
  "the",
  "for",
  "in",
  "on",
  "to",
  "a",
  "an",
  "&",
  "de",
  "la",
  "le",
  "du",
  "des",
  "et",
  "und",
  "der",
  "die",
  "das",
  "y",
  "del",
  "el",
  "en",
  "von",
  "van",
  "di",
]);

/** Abbreviation shape: 2–8 characters, starts with a capital, at least 2 capitals. */
const ABBR = /^[A-Z][A-Za-z0-9&/-]{1,7}$/;

function letters(abbr: string): string {
  return abbr.replace(/[^A-Za-z]/g, "").toLowerCase();
}

/** Initials of the content words (hyphen and slash parts count as words). */
function initials(words: string[]): string {
  return words
    .flatMap((w) => w.split(/[-/]/))
    .filter((w) => w && !STOP.has(w.toLowerCase()))
    .map((w) => w[0]!.toLowerCase())
    .join("");
}

function validAbbr(a: string): boolean {
  if (!ABBR.test(a)) return false;
  const caps = a.replace(/[^A-Z]/g, "").length;
  return caps >= 2 && letters(a).length >= 2;
}

/** The shortest run of words ending at the end of `before` whose initials spell the abbreviation. */
function longBefore(before: string, abbr: string): string | null {
  const words = before.trim().split(/\s+/).slice(-10);
  const want = letters(abbr);
  for (let k = 1; k <= words.length; k++) {
    const run = words.slice(-k);
    const first = run[0]!;
    if (STOP.has(first.toLowerCase())) continue;
    const ini = initials(run);
    if (ini === want) return run.join(" ");
    if (ini.length > want.length) break;
  }
  return null;
}

const clean = (s: string) =>
  s
    .replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "")
    .replace(/\s+/g, " ")
    .trim();

export function minePairs(text: string): Pair[] {
  const out: Pair[] = [];
  // Long form then (ABBR).
  for (const m of text.matchAll(/([\p{L}][\p{L}\p{N}&/' -]{3,120}?)\s*\(([^()\s]{2,8})\)/gu)) {
    const abbr = m[2]!;
    if (!validAbbr(abbr)) continue;
    const long = longBefore(m[1]!.split(/[,.;:\n•|]/).pop() ?? "", abbr);
    if (long) out.push({ abbr, long: clean(long) });
  }
  // ABBR then (long form).
  for (const m of text.matchAll(
    /(?:^|[^\p{L}\p{N}])([A-Z][A-Za-z0-9&/-]{1,7})\s*\(([^()]{4,80})\)/gu,
  )) {
    const abbr = m[1]!;
    if (!validAbbr(abbr)) continue;
    const words = m[2]!.trim().split(/\s+/);
    if (words.length < 2 || words.length > 8) continue;
    if (initials(words) === letters(abbr)) out.push({ abbr, long: clean(m[2]!) });
  }
  return out.filter((p) => p.long.split(" ").length >= 2 && p.long.length <= 80);
}

/** Do the abbreviation's letters spell the initials of `long` ("Network Operations Center" → NOC)? */
export function spellsAbbreviation(long: string, abbr: string): boolean {
  const want = letters(abbr);
  return want.length >= 2 && initials(long.trim().split(/\s+/)) === want;
}
