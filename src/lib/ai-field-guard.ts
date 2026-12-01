/**
 * Field guard: find the fields a schema silently blanked. Lenient AI schemas
 * (`.nullish().catch(null)`) turn a value in an unexpected shape into null so one
 * odd field never fails the whole answer — but that hid real data (a degree list
 * saved as "no education"). This compares the model's raw JSON with the
 * validated result and names every field the model DID return that came out
 * empty, with the shape it arrived in. Pure; no content leaves this function.
 */
export type DroppedField = { field: string; shape: string };

const empty = (v: unknown) =>
  v === null ||
  v === undefined ||
  (typeof v === "string" && v.trim() === "") ||
  (Array.isArray(v) && v.length === 0);

export function shapeOf(v: unknown): string {
  if (Array.isArray(v)) return v.length ? `array of ${shapeOf(v[0])}` : "empty array";
  if (v === null) return "null";
  return typeof v;
}

export function droppedFields(
  raw: unknown,
  parsed: unknown,
  prefix = "",
  depth = 0,
): DroppedField[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const out: DroppedField[] = [];
  const p = parsed as Record<string, unknown>;
  for (const [k, rv] of Object.entries(raw as Record<string, unknown>)) {
    // A key the schema renamed or does not keep is not a drop.
    if (!(k in p)) continue;
    const pv = p[k];
    const name = prefix ? `${prefix}.${k}` : k;
    if (!empty(rv) && empty(pv)) out.push({ field: name, shape: shapeOf(rv) });
    else if (depth < 1 && Array.isArray(rv) && Array.isArray(pv))
      rv.slice(0, 50).forEach((item, i) => {
        for (const d of droppedFields(item, pv[i], `${name}[]`, depth + 1))
          if (!out.some((o) => o.field === d.field)) out.push(d);
      });
    else if (depth < 1 && rv && typeof rv === "object" && !Array.isArray(rv))
      out.push(...droppedFields(rv, pv, name, depth + 1));
  }
  return out;
}
