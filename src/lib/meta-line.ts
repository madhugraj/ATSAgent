/**
 * Join short facts about a person or role ("Engineer · Chennai · 5 yrs") from
 * the parts that have a value, so a missing or blank field never leaves a
 * doubled separator ("· ·") behind.
 */
export function metaLine(
  parts: ReadonlyArray<string | number | null | undefined | false>,
  sep = " · ",
): string {
  return parts
    .map((p) => (typeof p === "number" ? String(p) : typeof p === "string" ? p.trim() : ""))
    .filter((p) => p.length > 0)
    .join(sep);
}
