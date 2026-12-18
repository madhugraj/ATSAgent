/**
 * One reading of typed search text for every search box and lookup, so
 * `"java"`, “java”, `JAVA ` and `  java` find what `java` finds.
 *
 * - normaliseSearch: curly quotes become straight ones, odd spaces (non-breaking,
 *   tabs, new lines) become one space, ends trimmed.
 * - plainSearch: the same with quote marks removed — a plain search reads the
 *   words, not the quotes around them.
 * - matchesSearch: every word of the search appears in at least one field
 *   (case ignored), so words may come from different fields but never match
 *   across two fields joined together.
 * - escapeLike: a value used inside ILIKE matches literally (% and _ are not
 *   wildcards).
 */
const QUOTES: Record<string, string> = {
  "“": '"',
  "”": '"',
  "„": '"',
  "«": '"',
  "»": '"',
  "‘": "'",
  "’": "'",
};

export function normaliseSearch(q: string | null | undefined): string {
  return (q ?? "")
    .replace(/[“”„«»‘’]/g, (c) => QUOTES[c] ?? c)
    .replace(/[\s\u00A0\u2000-\u200B\u202F\u205F\u3000]+/g, " ")
    .trim();
}

export function plainSearch(q: string | null | undefined): string {
  return normaliseSearch(normaliseSearch(q).replace(/"/g, " "))
    .replace(/^'+|'+$/g, "")
    .trim();
}

/** The words of a plain search, lower-cased. */
export function searchWords(q: string | null | undefined): string[] {
  return plainSearch(q).toLowerCase().split(" ").filter(Boolean);
}

export function matchesSearch(
  q: string | null | undefined,
  fields: ReadonlyArray<string | null | undefined>,
): boolean {
  const words = searchWords(q);
  if (!words.length) return true;
  const hay = fields.map((f) => normaliseSearch(f).toLowerCase()).filter(Boolean);
  return words.every((w) => hay.some((f) => f.includes(w)));
}

export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}
