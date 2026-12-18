/**
 * Client-safe error → toast text. Drizzle surfaces driver failures as
 * "Failed query: …" SQL dumps — log those for diagnosis but never show raw
 * SQL to a user. A server-side input check (zod) arrives as a JSON list of
 * issues; it is turned into its first issue in plain words. Everything else
 * (permissions, plain messages) passes through untouched.
 */
export function errorToastMessage(e: unknown, fallback: string): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  if (/^Failed query/.test(raw)) {
    console.error("server call failed:", raw);
    return fallback;
  }
  return validationMessage(raw) ?? (raw || fallback);
}

type Issue = {
  code?: string;
  origin?: string;
  minimum?: number | string;
  maximum?: number | string;
  path?: (string | number)[];
  message?: string;
};

/** "ctcBandMin" → "Ctc band min"; the last named path segment, or "This field". */
function fieldName(path: Issue["path"]): string {
  const key = [...(path ?? [])].reverse().find((p): p is string => typeof p === "string");
  if (!key) return "This field";
  const words = key
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The first issue of a server validation failure (a zod issue list, as its
 * error message) in plain words; null when the text is not one.
 */
export function validationMessage(raw: string): string | null {
  const text = raw.trim();
  if (!text.startsWith("[")) return null;
  let issues: unknown;
  try {
    issues = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(issues) || !issues.length) return null;
  const first = issues[0] as Issue;
  if (!first || typeof first !== "object" || !("code" in first || "message" in first)) return null;
  const field = fieldName(first.path);
  const unit = first.origin === "array" || first.origin === "set" ? "items" : "characters";
  switch (first.code) {
    case "too_small":
      if (first.origin === "number" || first.origin === "int" || first.origin === "bigint")
        return `${field} must be at least ${first.minimum}.`;
      return Number(first.minimum) <= 1 && unit === "characters"
        ? `${field} cannot be empty.`
        : `${field} must have at least ${first.minimum} ${unit}.`;
    case "too_big":
      if (first.origin === "number" || first.origin === "int" || first.origin === "bigint")
        return `${field} must be at most ${first.maximum}.`;
      return `${field} can have at most ${first.maximum} ${unit}.`;
    case "invalid_type":
      return `${field} is missing or not valid.`;
    case "invalid_format":
    case "invalid_string":
      return `${field} is not in a valid format.`;
    case "invalid_value":
    case "invalid_enum_value":
      return `${field} is not one of the allowed choices.`;
    default:
      return `${field}: ${first.message ?? "is not valid"}.`.replace(/\.\.$/, ".");
  }
}
