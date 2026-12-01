/**
 * Field guard ledger (migration 0102). Fire-and-forget like the AI usage ledger:
 * recording an issue must never break the call it describes.
 */
import { db } from "./db";
import { aiFieldIssues } from "@db/schema";
import type { DroppedField } from "../lib/ai-field-guard";

export async function recordFieldIssues(input: {
  orgId?: string | null | undefined;
  feature: string;
  kind: "dropped" | "missing";
  fields: DroppedField[];
}): Promise<void> {
  if (!input.fields.length) return;
  try {
    await db.insert(aiFieldIssues).values(
      input.fields.slice(0, 20).map((f) => ({
        orgId: input.orgId ?? null,
        feature: input.feature,
        field: f.field.slice(0, 120),
        kind: input.kind,
        shape: f.shape.slice(0, 60),
      })),
    );
    const { log } = await import("./log");
    log.warn(`ai.field_${input.kind}`, {
      ...(input.orgId ? { org_id: input.orgId } : {}),
      feature: input.feature,
      fields: input.fields.map((f) => `${f.field} (${f.shape})`),
    });
  } catch (e) {
    console.error("[ai-field-issues] recording failed", input.feature, e);
  }
}

/** Words that show a CV states an education section or a degree. */
const EDUCATION_WORDS =
  /\b(education|academic|bachelor|master|degree|diploma|university|universidad|universit[aäé]t|college|b\.?\s?sc|m\.?\s?sc|b\.?\s?eng|m\.?\s?eng|mba|ph\.?\s?d|b\.?\s?tech|m\.?\s?tech)\b/i;

/**
 * After a CV parse: record a field the model left empty although the CV plainly
 * has it (today: education — the gap that hid 91% of one pilot's degrees).
 */
export async function checkCvParse(input: {
  orgId?: string | null | undefined;
  feature: string;
  resumeText: string;
  education: string | null | undefined;
}): Promise<void> {
  if ((input.education ?? "").trim()) return;
  if (!EDUCATION_WORDS.test(input.resumeText)) return;
  await recordFieldIssues({
    orgId: input.orgId,
    feature: input.feature,
    kind: "missing",
    fields: [
      { field: "education", shape: "empty while the CV names a degree or education section" },
    ],
  });
}
