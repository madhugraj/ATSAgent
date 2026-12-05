/** Lower-case, accents folded, single spaces — how glossary and search terms are compared. */
export function normTerm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Does `hay` (already normalised) mention `term` (normalised)? Short terms must
 * stand alone — "ran" never matches "grand" — with word edges that work in any
 * script, not only ASCII.
 */
export function termHit(hay: string, term: string): boolean {
  if (!term) return false;
  if (term.length <= 3)
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(term)}($|[^\\p{L}\\p{N}])`, "u").test(hay);
  return hay.includes(term);
}

const exactCache = new Map<string, RegExp>();
/**
 * Case-sensitive whole-word hit on raw text — for abbreviations, so "RAN"
 * matches "RAN rollout" but never "ran the team".
 */
export function exactHit(raw: string, abbr: string): boolean {
  if (!abbr) return false;
  let re = exactCache.get(abbr);
  if (!re) {
    re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(abbr)}($|[^\\p{L}\\p{N}])`, "u");
    if (exactCache.size > 5000) exactCache.clear();
    exactCache.set(abbr, re);
  }
  return re.test(raw);
}
