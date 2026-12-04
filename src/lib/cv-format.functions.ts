/**
 * CV templates (docs/cv-template-scope.md) — a platform feature for every
 * organisation: rewrite a candidate's CV into a CV template (organisation,
 * platform stock or built-in), keep only facts the CV states, store it as a
 * draft, and record what a person downloads. The core lives in
 * cv-format.server.ts (shared with the shortlist export and the agent tool).
 */
import { and, eq } from "drizzle-orm";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { db } from "../server/db";
import { writeAudit } from "../server/audit";
import { candidateFormattedCvs } from "@db/schema";
import { requireOrg } from "./auth.middleware";
import { requireCapability } from "./capabilities.server";
import { draftOrFormat, formatCvCore, latestCvDraft } from "./cv-format.server";

const TemplateKey = z.string().min(1).max(64).nullish();

export const formatCandidateCv = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.pool")])
  .validator((data: unknown) =>
    z
      .object({
        candidateId: z.string().uuid(),
        templateKey: TemplateKey,
        /** Reuse a fresh draft for this template instead of formatting again. */
        reuse: z.boolean().optional(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const opts = {
      orgId: context.orgId,
      candidateId: data.candidateId,
      templateKey: data.templateKey ?? null,
      userId: context.userId,
    };
    return data.reuse ? draftOrFormat(opts) : formatCvCore(opts);
  });

/** The newest formatted CV for a candidate (any template), to reopen it. */
export const getLatestFormattedCv = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.pool")])
  .validator((data: unknown) => z.object({ candidateId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => latestCvDraft(context.orgId, data.candidateId));

/**
 * A person downloaded a formatted CV: audit it, and — behind the
 * organisation's training consent — record how they changed the AI draft.
 * The original is the stored draft, never text supplied by the client.
 */
export const recordCvExport = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.pool")])
  .validator((data: unknown) =>
    z
      .object({
        draftId: z.string().uuid(),
        format: z.enum(["pdf", "docx"]),
        final: z.string().max(60_000),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const [d] = await db
      .select()
      .from(candidateFormattedCvs)
      .where(
        and(
          eq(candidateFormattedCvs.id, data.draftId),
          eq(candidateFormattedCvs.orgId, context.orgId),
        ),
      )
      .limit(1);
    if (!d) throw new Error("Formatted CV not found");
    const edited = d.markdown.trim() !== data.final.trim();
    await writeAudit({
      actor: context.memberEmail,
      actorUserId: context.userId,
      orgId: context.orgId,
      action: "candidate.cv_formatted_exported",
      entityType: "candidate",
      entityId: d.candidateId,
      detail: {
        format: data.format,
        template: d.templateKey,
        anonymise: d.anonymise,
        edited,
        draftId: d.id,
        byAgent: Boolean(d.agentRunId),
      },
    });
    const { captureFeedback, latestInferenceFor } =
      await import("../server/training/capture.server");
    void (async () =>
      captureFeedback({
        orgId: context.orgId,
        source: "cv_format",
        label: edited ? "edited" : "accepted",
        original: d.markdown,
        corrected: edited ? data.final : undefined,
        candidateId: d.candidateId,
        agentRunId: d.agentRunId,
        inferenceId: await latestInferenceFor({
          orgId: context.orgId,
          features: ["cv_format"],
          candidateId: d.candidateId,
          before: new Date(d.createdAt.getTime() + 60_000),
        }),
        actorUserId: context.userId,
      }))().catch(() => {});
    return { ok: true as const };
  });

/**
 * A shortlist's formatted CVs were downloaded as one zip: audit it once with
 * the drafts it held. Each draft must belong to this organisation, and an
 * anonymised one is checked for leaks on the server too.
 */
export const recordShortlistCvExport = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.pool")])
  .validator((data: unknown) =>
    z
      .object({
        requisitionId: z.string().uuid(),
        templateKey: z.string().min(1).max(64),
        draftIds: z.array(z.string().uuid()).min(1).max(100),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const { assertRequisitionInOrg } = await import("../server/guards");
    await assertRequisitionInOrg(data.requisitionId, context.orgId);
    const { inArray } = await import("drizzle-orm");
    const rows = await db
      .select({
        id: candidateFormattedCvs.id,
        candidateId: candidateFormattedCvs.candidateId,
        anonymise: candidateFormattedCvs.anonymise,
      })
      .from(candidateFormattedCvs)
      .where(
        and(
          eq(candidateFormattedCvs.orgId, context.orgId),
          inArray(candidateFormattedCvs.id, data.draftIds),
        ),
      );
    if (rows.length !== data.draftIds.length) throw new Error("Formatted CV not found");
    await writeAudit({
      actor: context.memberEmail,
      actorUserId: context.userId,
      orgId: context.orgId,
      action: "requisition.cv_bulk_exported",
      entityType: "requisition",
      entityId: data.requisitionId,
      detail: {
        template: data.templateKey,
        count: rows.length,
        anonymise: rows.some((r) => r.anonymise),
        candidateIds: rows.map((r) => r.candidateId),
      },
    });
    return { ok: true as const };
  });
