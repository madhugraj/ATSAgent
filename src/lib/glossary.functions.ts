/**
 * Organisation glossary page (docs/org-glossary-plan.md): list the concepts and
 * their forms; the HR head or CBO approves, blocks or adds forms. Every query is
 * scoped to the organisation; decisions are audited.
 */
import { createServerFn } from "@tanstack/react-start";
import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";

import { glossaryConcepts, glossaryForms } from "@db/schema";
import { db } from "../server/db";
import { normTerm, termHit } from "./term-norm";
import { assertRole, requireOrg, type AppRole } from "./auth.middleware";

const READERS: AppRole[] = ["recruiter", "hr_head", "president_cbo"];
const DECIDERS: AppRole[] = ["hr_head", "president_cbo"];

export type GlossaryRow = {
  conceptId: string;
  label: string;
  forms: {
    id: string;
    term: string;
    lang: string;
    form: string;
    source: string;
    status: string;
    evidence: number;
    /** The form matches the search text. */
    match: boolean;
  }[];
};

export const listGlossaryFn = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((d: unknown) =>
    z
      .object({
        status: z.enum(["all", "suggested", "approved", "blocked"]).default("all"),
        source: z.enum(["all", "learned_miss", "ai_expansion", "person"]).default("all"),
        q: z.string().max(80).default(""),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertRole(context.userId, context.orgId, READERS);
    const where = [
      eq(glossaryForms.orgId, context.orgId),
      eq(glossaryConcepts.orgId, context.orgId),
    ];
    const q = data.q.trim();
    // A search looks through every term, whatever view is open.
    if (!q && data.status !== "all") where.push(eq(glossaryForms.status, data.status));
    if (!q && data.source !== "all") where.push(eq(glossaryForms.source, data.source));
    if (q) {
      const like = `%${data.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(or(ilike(glossaryConcepts.label, like), ilike(glossaryForms.termDisplay, like))!);
    }
    const hits = await db
      .selectDistinct({ id: glossaryConcepts.id })
      .from(glossaryForms)
      .innerJoin(glossaryConcepts, eq(glossaryConcepts.id, glossaryForms.conceptId))
      .where(and(...where))
      .limit(500);
    const ids = hits.map((h) => h.id);
    const counts = (await db
      .select({
        status: glossaryForms.status,
        source: glossaryForms.source,
        n: sql<number>`count(*)::int`,
      })
      .from(glossaryForms)
      .where(eq(glossaryForms.orgId, context.orgId))
      .groupBy(glossaryForms.status, glossaryForms.source)) as {
      status: string;
      source: string;
      n: number;
    }[];
    if (!ids.length) return { rows: [] as GlossaryRow[], counts };
    const formWhere = [
      eq(glossaryForms.orgId, context.orgId),
      inArray(glossaryForms.conceptId, ids),
    ];
    if (!q && data.status !== "all") formWhere.push(eq(glossaryForms.status, data.status));
    if (!q && data.source !== "all") formWhere.push(eq(glossaryForms.source, data.source));
    const nq = normTerm(q);
    const rows = await db
      .select({
        conceptId: glossaryConcepts.id,
        label: glossaryConcepts.label,
        id: glossaryForms.id,
        term: glossaryForms.termDisplay,
        lang: glossaryForms.lang,
        form: glossaryForms.form,
        source: glossaryForms.source,
        status: glossaryForms.status,
        evidence: glossaryForms.evidence,
      })
      .from(glossaryForms)
      .innerJoin(glossaryConcepts, eq(glossaryConcepts.id, glossaryForms.conceptId))
      .where(and(...formWhere))
      .orderBy(glossaryConcepts.label, desc(glossaryForms.evidence));
    const byConcept = new Map<string, GlossaryRow>();
    for (const r of rows) {
      const g = byConcept.get(r.conceptId) ?? { conceptId: r.conceptId, label: r.label, forms: [] };
      g.forms.push({
        id: r.id,
        term: r.term,
        lang: r.lang,
        form: r.form,
        source: r.source,
        status: r.status,
        evidence: r.evidence,
        match: !!nq && termHit(normTerm(r.term), nq),
      });
      byConcept.set(r.conceptId, g);
    }
    let out = [...byConcept.values()];
    if (nq) {
      // Short searches (RAN, SDN) match whole words only, as matching does —
      // "RAN" must not find "transmission". Exact terms first, then other
      // term matches, then requirements whose label matches.
      const rank = (g: GlossaryRow) =>
        g.forms.some((f) => normTerm(f.term) === nq)
          ? 0
          : g.forms.some((f) => f.match)
            ? 1
            : termHit(normTerm(g.label), nq)
              ? 2
              : 3;
      out = out
        .map((g) => ({ g, r: rank(g) }))
        .filter((x) => x.r < 3)
        .sort((a, b) => a.r - b.r)
        .map((x) => x.g);
    }
    return { rows: out, counts };
  });

export const decideGlossaryFormFn = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((d: unknown) =>
    z
      .object({
        ids: z.array(z.string().uuid()).min(1).max(200),
        status: z.enum(["approved", "blocked", "suggested"]),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertRole(
      context.userId,
      context.orgId,
      DECIDERS,
      "Only the HR head or the CBO can approve or block glossary terms.",
    );
    const changed = await db
      .update(glossaryForms)
      .set({
        status: data.status,
        decidedBy: context.userId,
        decidedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(glossaryForms.orgId, context.orgId), inArray(glossaryForms.id, data.ids)))
      .returning({ id: glossaryForms.id, term: glossaryForms.termDisplay });
    const { writeAudit } = await import("../server/audit");
    await writeAudit({
      actor: context.memberEmail ?? context.userId,
      orgId: context.orgId,
      actorUserId: context.userId,
      action: `glossary.form_${data.status}`,
      entityType: "glossary_form",
      detail: { terms: changed.map((c) => c.term) },
    });
    return { changed: changed.length };
  });

export const addGlossaryFormFn = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((d: unknown) =>
    z
      .object({
        label: z.string().trim().min(2).max(300),
        term: z.string().trim().min(2).max(80),
        lang: z
          .string()
          .regex(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/)
          .default("en"),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertRole(
      context.userId,
      context.orgId,
      DECIDERS,
      "Only the HR head or the CBO can add glossary terms.",
    );
    const { recordForms } = await import("../server/glossary/glossary.server");
    await recordForms(context.orgId, [
      { label: data.label, term: data.term, lang: data.lang, source: "person" },
    ]);
    // A person's own term is approved as added.
    await db
      .update(glossaryForms)
      .set({ status: "approved", decidedBy: context.userId, decidedAt: new Date() })
      .where(
        and(
          eq(glossaryForms.orgId, context.orgId),
          eq(glossaryForms.term, normTerm(data.term)),
          eq(glossaryForms.lang, data.lang),
          inArray(
            glossaryForms.conceptId,
            db
              .select({ id: glossaryConcepts.id })
              .from(glossaryConcepts)
              .where(
                and(
                  eq(glossaryConcepts.orgId, context.orgId),
                  sql`lower(${glossaryConcepts.label}) = ${data.label.toLowerCase()}`,
                ),
              ),
          ),
        ),
      );
    const { writeAudit } = await import("../server/audit");
    await writeAudit({
      actor: context.memberEmail ?? context.userId,
      orgId: context.orgId,
      actorUserId: context.userId,
      action: "glossary.form_added",
      entityType: "glossary_form",
      detail: { label: data.label, term: data.term, lang: data.lang },
    });
    return { ok: true as const };
  });
