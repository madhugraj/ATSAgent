/**
 * CV templates (docs/cv-template-scope.md §6): the Intake & matching agent
 * prepares formatted CVs for a requisition's shortlisted candidates — drafts
 * only. A person opens each in Format CV (or the shortlist's CV export),
 * reviews it beside the original and decides what is downloaded and sent;
 * nothing leaves the organisation from this tool.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "../db";
import { applications, requisitions } from "@db/schema";
import { registerTool } from "./registry";

/** At most this many CVs are formatted per call (each is one AI call). */
export const CV_DRAFTS_PER_CALL = 10;

export function registerCvTools(): void {
  registerTool({
    name: "submit_formatted_cvs",
    description:
      "Prepare formatted CV drafts for this requisition's shortlisted candidates in the organisation's default CV template (or a named one). Drafts only — a person reviews each and decides what is downloaded or sent. Candidates with a fresh draft are skipped. Returns how many were prepared, reused and failed, and how many facts the check removed.",
    input: z.object({
      requisitionId: z.string().uuid(),
      /** A CV template the person named; the organisation's default otherwise. */
      templateName: z.string().min(1).max(80).optional(),
    }),
    risk: "write",
    capability: "matching.pool",
    skills: ["cv_format"],
    describe: () => "Prepare formatted CV drafts for the shortlisted candidates",
    run: async (ctx, i) => {
      const [req] = await db
        .select({ id: requisitions.id })
        .from(requisitions)
        .where(and(eq(requisitions.id, i.requisitionId), eq(requisitions.orgId, ctx.orgId)))
        .limit(1);
      if (!req) throw new Error("Requisition not found");

      let templateKey: string | null = null;
      if (i.templateName) {
        const { findTemplateByName } = await import("@/lib/templates.server");
        const { match, names } = await findTemplateByName(ctx.orgId, "cv", i.templateName);
        if (!match)
          throw new Error(
            `There is no CV template named "${i.templateName}". CV templates: ${names.join(", ") || "none"}.`,
          );
        templateKey = match.id;
      }

      const rows = await db
        .select({ candidateId: applications.candidateId })
        .from(applications)
        .where(
          and(
            eq(applications.orgId, ctx.orgId),
            eq(applications.requisitionId, req.id),
            eq(applications.stage, "shortlisted"),
          ),
        );

      const { draftOrFormat } = await import("@/lib/cv-format.server");
      let prepared = 0;
      let reused = 0;
      let factsRemoved = 0;
      const failed: string[] = [];
      for (const r of rows) {
        if (prepared >= CV_DRAFTS_PER_CALL) break;
        const out = await draftOrFormat({
          orgId: ctx.orgId,
          candidateId: r.candidateId,
          templateKey,
          userId: ctx.principalUserId,
          agentRunId: ctx.runId,
        });
        if (!out.ok) {
          failed.push(out.error);
          continue;
        }
        if (out.reused) reused += 1;
        else {
          prepared += 1;
          factsRemoved += out.draft.dropped.length;
        }
      }
      return {
        shortlisted: rows.length,
        prepared,
        reused,
        failed: failed.length,
        failureReasons: [...new Set(failed)].slice(0, 3),
        factsRemoved,
        remaining: Math.max(0, rows.length - prepared - reused - failed.length),
      };
    },
  });
}
