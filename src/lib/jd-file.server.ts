/**
 * Filing a JD from the requisition page, server-side in one step. The client
 * never sends JD content to be stored: it asks for a draft (generated here
 * from the requisition) or hands over the person's own text (checked here —
 * "is this a job description?" — before anything is filed). The same checks
 * the JD agent's tools apply, so no path files a proposal, tender or CV as a JD.
 */
import { and, eq } from "drizzle-orm";

import { contentTemplates, departments, requisitions } from "@db/schema";
import { db } from "../server/db";
import { placeLabel } from "./work-mode";
import { saveJobDescriptionCore, type LifecycleActor } from "./requisitions.server";

async function loadReq(orgId: string, requisitionId: string) {
  const [r] = await db
    .select()
    .from(requisitions)
    .where(and(eq(requisitions.id, requisitionId), eq(requisitions.orgId, orgId)))
    .limit(1);
  if (!r) throw new Error("Requisition not found");
  return r;
}

/** Draft the JD from the requisition's own fields and file it as the next version. */
export async function draftAndFileJd(
  actor: LifecycleActor,
  input: { requisitionId: string; templateId?: string | null },
): Promise<{ version: number; status: "approved" | "pending_dh" }> {
  const r = await loadReq(actor.orgId, input.requisitionId);
  if (!["approved", "pending_dh", "pending_hr", "pending_cbo"].includes(r.status))
    throw new Error("A job description is drafted once the requisition is raised for approval.");
  const [dept] = r.departmentId
    ? await db
        .select({ name: departments.name })
        .from(departments)
        .where(and(eq(departments.id, r.departmentId), eq(departments.orgId, actor.orgId)))
        .limit(1)
    : [];
  const [template] = input.templateId
    ? await db
        .select({ id: contentTemplates.id, name: contentTemplates.name })
        .from(contentTemplates)
        .where(
          and(
            eq(contentTemplates.id, input.templateId),
            eq(contentTemplates.orgId, actor.orgId),
            eq(contentTemplates.kind, "jd"),
          ),
        )
        .limit(1)
    : [];
  const { employmentWords } = await import("../server/agents/tools");
  const { generateJdCore } = await import("./matching.functions");
  const jd = await generateJdCore(actor.orgId, {
    title: r.title,
    department: dept?.name ?? null,
    location: placeLabel(r.location, r.workMode),
    experienceMin: r.experienceMin,
    experienceMax: r.experienceMax,
    mustHave: r.mustHaveSkills,
    goodToHave: r.goodToHaveSkills,
    responsibilities: r.responsibilities,
    education: r.educationRequirement,
    reportingTo: r.hiringManager,
    templateId: template?.id ?? null,
    employment: employmentWords(r.kindOfWork, r.contractMonths, r.extendable),
  });
  const saved = await saveJobDescriptionCore(actor, {
    requisitionId: r.id,
    jd,
    templateId: template?.id ?? null,
    templateName: template?.name ?? null,
  });
  return { version: saved.version, status: saved.status };
}

/**
 * The person's own JD (pasted or a file's text): checked to be a job
 * description, filed word for word, and always sent to the department head —
 * even where the requisition's approval would cover a drafted JD. Blank
 * must-have / good-to-have skills and experience on the requisition are
 * filled from it; nothing already set is overwritten.
 */
export async function importAndFileOwnJd(
  actor: LifecycleActor,
  input: { requisitionId: string; jdText: string },
): Promise<{ version: number; status: "approved" | "pending_dh"; filled: string[] }> {
  const text = input.jdText.trim();
  if (text.length < 200)
    throw new Error("That is too short to be a job description — paste or upload the full JD.");
  const r = await loadReq(actor.orgId, input.requisitionId);
  const { importJdCore } = await import("./matching.functions");
  // Throws, filing nothing, when the document is not a job description.
  const parsed = await importJdCore(actor.orgId, { jdText: text, title: r.title });
  const saved = await saveJobDescriptionCore(
    actor,
    { requisitionId: r.id, jd: { ...parsed, full_text: text } },
    { forceReview: true },
  );
  const patch: Partial<typeof requisitions.$inferInsert> = {};
  if (parsed.must_have.length && !r.mustHaveSkills.length) patch.mustHaveSkills = parsed.must_have;
  if (parsed.good_to_have.length && !r.goodToHaveSkills.length)
    patch.goodToHaveSkills = parsed.good_to_have;
  if ((parsed.experience_min || parsed.experience_max) && !r.experienceMin && !r.experienceMax) {
    patch.experienceMin = Math.round(parsed.experience_min);
    patch.experienceMax = Math.round(Math.max(parsed.experience_max, parsed.experience_min));
  }
  if (Object.keys(patch).length)
    await db
      .update(requisitions)
      .set(patch)
      .where(and(eq(requisitions.id, r.id), eq(requisitions.orgId, actor.orgId)));
  return { version: saved.version, status: saved.status, filled: Object.keys(patch) };
}
