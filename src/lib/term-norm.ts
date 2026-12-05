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
