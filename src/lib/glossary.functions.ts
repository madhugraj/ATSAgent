/**
 * Glossary page — the organisation thesaurus (docs/org-glossary-plan.md): its
 * concepts and the labels they are written with. The HR head or CBO approves,
 * blocks or adds labels; recruiters may look. Every query is scoped to the
 * organisation; decisions are audited. Platform starter-pack labels (org_id
 * null) are listed too; a decision on one is stored as the organisation's own
 * copy of that label, so it never changes another organisation's vocabulary.
 */
import { createServerFn } from "@tanstack/react-start";
import { and, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { organizations, thesaurusConcepts, thesaurusLabels } from "@db/schema";
import { writeAudit } from "../server/audit";
import { db } from "../server/db";
import { assertRole, requireOrg, requirePlatformAdmin, type AppRole } from "./auth.middleware";
import { normTerm, termHit } from "./term-norm";
import { labelConfidence, type Confidence } from "./thesaurus-confidence";

const READERS: AppRole[] = ["recruiter", "hr_head", "president_cbo"];
const DECIDERS: AppRole[] = ["hr_head", "president_cbo"];

export type GlossaryLabel = {
  id: string;
  text: string;
  lang: string;
  type: string;
  trust: string;
  source: string;
  evidence: number;
  /** Why the background check promoted, blocked or left it. */
  note: string | null;
  /** 0–100 from the evidence, with the reasons. */
  confidence: Confidence;
  /** The label matches the search text. */
  match: boolean;
};
export type GlossaryRow = { conceptId: string; label: string; labels: GlossaryLabel[] };

const View = z.enum(["review", "all", "approved", "blocked"]);

export const listGlossaryFn = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((d: unknown) =>
    z.object({ view: View.default("all"), q: z.string().max(80).default("") }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertRole(context.userId, context.orgId, READERS);
    return glossaryList(context.orgId, data.view, data.q);
  });

/**
 * The same list for any organisation, read-only, for the product super admin.
 * With no organisation named it opens on the first one; opening an
 * organisation's glossary (not each search) is audited as a cross-tenant read.
 */
export const listGlossaryForFn = createServerFn({ method: "POST" })
  .middleware([requirePlatformAdmin])
  .validator((d: unknown) =>
    z
      .object({
        orgId: z.string().uuid().optional(),
        view: View.default("all"),
        q: z.string().max(80).default(""),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const orgs = (
      await db
        .select({
          id: organizations.id,
          name: organizations.name,
          createdAt: organizations.createdAt,
        })
        .from(organizations)
        .orderBy(organizations.createdAt)
        .limit(500)
    ).map((o) => ({ id: o.id, name: o.name }));
    const orgId = data.orgId ?? orgs[0]?.id;
    if (!orgId || !orgs.some((o) => o.id === orgId))
      throw new Error("That organisation no longer exists.");
    if (!data.q.trim())
      await writeAudit({
        actor: context.email,
        actorUserId: context.userId,
        orgId,
        action: "platform.glossary.read",
        entityType: "organization",
        entityId: orgId,
        detail: { view: data.view },
      });
    return {
      ...(await glossaryList(orgId, data.view, data.q)),
      orgId,
    };
  });

/** Organisations the super admin can open on the Glossary page. */
export const listGlossaryOrgsFn = createServerFn({ method: "POST" })
  .middleware([requirePlatformAdmin])
  .handler(async () =>
    (
      await db
        .select({ id: organizations.id, name: organizations.name })
        .from(organizations)
        .limit(500)
    ).sort((a, b) => a.name.localeCompare(b.name)),
  );

async function glossaryList(
  orgId: string,
  view: z.infer<typeof View>,
  rawQ: string,
): Promise<{ rows: GlossaryRow[]; counts: { trust: string; n: number }[] }> {
  {
    const data = { view, q: rawQ };
    const context = { orgId };
    const q = data.q.trim();
    const nq = normTerm(q);
    const trustFilter =
      data.view === "review"
        ? eq(thesaurusLabels.trust, "suggested")
        : data.view === "approved"
          ? eq(thesaurusLabels.trust, "approved")
          : data.view === "blocked"
            ? eq(thesaurusLabels.trust, "blocked")
            : undefined;
    const where = [
      or(eq(thesaurusLabels.orgId, context.orgId), isNull(thesaurusLabels.orgId))!,
      or(eq(thesaurusConcepts.orgId, context.orgId), isNull(thesaurusConcepts.orgId))!,
      isNull(thesaurusLabels.clientId),
    ];
    // Employers, universities and other names are not part of the vocabulary;
    // they show only under Blocked or when searched for, so a wrong call can be undone.
    if (!q && data.view !== "blocked") where.push(sql`${thesaurusConcepts.kind} <> 'organisation'`);
    // A search looks through every label, whatever view is open.
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(or(ilike(thesaurusConcepts.label, like), ilike(thesaurusLabels.text, like))!);
    } else if (trustFilter) where.push(trustFilter);
    const hits = await db
      .select({ id: thesaurusConcepts.id })
      .from(thesaurusLabels)
      .innerJoin(thesaurusConcepts, eq(thesaurusConcepts.id, thesaurusLabels.conceptId))
      .where(and(...where))
      .groupBy(thesaurusConcepts.id)
      .orderBy(desc(sql`max(${thesaurusLabels.evidence})`))
      .limit(q ? 500 : 150);
    const counts = (await db
      .select({ trust: thesaurusLabels.trust, n: sql<number>`count(*)::int` })
      .from(thesaurusLabels)
      .where(eq(thesaurusLabels.orgId, context.orgId))
      .groupBy(thesaurusLabels.trust)) as { trust: string; n: number }[];
    const ids = hits.map((h) => h.id);
    if (!ids.length) return { rows: [] as GlossaryRow[], counts };
    const labelWhere = [
      or(eq(thesaurusLabels.orgId, context.orgId), isNull(thesaurusLabels.orgId))!,
      isNull(thesaurusLabels.clientId),
      inArray(thesaurusLabels.conceptId, ids),
    ];
    if (!q && trustFilter) labelWhere.push(trustFilter);
    const rows = await db
      .select({
        conceptId: thesaurusConcepts.id,
        label: thesaurusConcepts.label,
        id: thesaurusLabels.id,
        text: thesaurusLabels.text,
        cs: thesaurusLabels.caseSensitive,
        lang: thesaurusLabels.lang,
        type: thesaurusLabels.type,
        trust: thesaurusLabels.trust,
        source: thesaurusLabels.source,
        evidence: thesaurusLabels.evidence,
        note: thesaurusLabels.checkNote,
        signals: thesaurusLabels.checkSignals,
        decided: thesaurusLabels.decidedBy,
        org: thesaurusLabels.orgId,
        norm: thesaurusLabels.textNorm,
      })
      .from(thesaurusLabels)
      .innerJoin(thesaurusConcepts, eq(thesaurusConcepts.id, thesaurusLabels.conceptId))
      .where(and(...labelWhere))
      .orderBy(desc(thesaurusLabels.evidence));
    const byConcept = new Map<string, GlossaryRow>(
      ids.map((id) => [id, { conceptId: id, label: "", labels: [] }]),
    );
    // A platform label the organisation decided on shows once, as its own copy.
    const own = new Set(
      rows.filter((r) => r.org).map((r) => `${r.conceptId}|${r.lang}|${r.norm}|${r.cs}`),
    );
    for (const r of rows) {
      if (!r.org && own.has(`${r.conceptId}|${r.lang}|${r.norm}|${r.cs}`)) continue;
      const g = byConcept.get(r.conceptId)!;
      g.label = r.label;
      g.labels.push({
        id: r.id,
        text: r.text,
        lang: r.lang,
        type: r.type,
        trust: r.trust,
        source: r.source,
        evidence: r.evidence,
        note: r.note,
        confidence: labelConfidence({
          trust: r.trust,
          source: r.source,
          type: r.type,
          evidence: r.evidence,
          decided: !!r.decided,
          signals: r.signals,
        }),
        // Abbreviations match the search as one word (RAN), other labels as words.
        match:
          !!nq && (r.cs ? r.text.toLowerCase() === q.toLowerCase() : termHit(normTerm(r.text), nq)),
      });
    }
    let out = [...byConcept.values()].filter((g) => g.labels.length);
    if (nq) {
      // Exact label first, then other label matches, then concept-name matches.
      const rank = (g: GlossaryRow) =>
        g.labels.some((l) => normTerm(l.text) === nq)
          ? 0
          : g.labels.some((l) => l.match)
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
  }
}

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
      .update(thesaurusLabels)
      .set({
        trust: data.status,
        decidedBy: context.userId,
        decidedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(thesaurusLabels.orgId, context.orgId), inArray(thesaurusLabels.id, data.ids)))
      .returning({ id: thesaurusLabels.id, text: thesaurusLabels.text });
    // Platform labels: the decision becomes the organisation's own copy.
    const shared = await db
      .select()
      .from(thesaurusLabels)
      .where(and(isNull(thesaurusLabels.orgId), inArray(thesaurusLabels.id, data.ids)));
    if (shared.length) {
      const { copyPlatformLabels } = await import("../server/thesaurus/thesaurus.server");
      const copied = await copyPlatformLabels(context.orgId, context.userId, shared, data.status);
      changed.push(...copied);
    }
    const { writeAudit } = await import("../server/audit");
    await writeAudit({
      actor: context.memberEmail ?? context.userId,
      orgId: context.orgId,
      actorUserId: context.userId,
      action: `glossary.label_${data.status}`,
      entityType: "thesaurus_label",
      detail: { labels: changed.map((c) => c.text) },
    });
    return { changed: changed.length };
  });

export const addGlossaryFormFn = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((d: unknown) =>
    z
      .object({
        label: z.string().trim().min(2).max(200),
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
    const t = await import("../server/thesaurus/thesaurus.server");
    // A term for a concept the platform already knows extends it, not a copy.
    const conceptId =
      (await t.platformConceptByName(data.label)) ??
      (await t.upsertConcept(context.orgId, data.label));
    // A person's own labels are approved as added; an abbreviation stays case-sensitive.
    await t.addLabels(context.orgId, conceptId, [
      { text: data.label, type: "preferred", source: "person", trust: "approved" },
      {
        text: data.term,
        type: t.isAbbreviation(data.term)
          ? "abbreviation"
          : data.lang === "en"
            ? "synonym"
            : "translation",
        lang: data.lang,
        source: "person",
        trust: "approved",
      },
    ]);
    await db
      .update(thesaurusLabels)
      .set({ trust: "approved", decidedBy: context.userId, decidedAt: new Date() })
      .where(
        and(
          eq(thesaurusLabels.orgId, context.orgId),
          eq(thesaurusLabels.conceptId, conceptId),
          inArray(thesaurusLabels.textNorm, [normTerm(data.label), normTerm(data.term)]),
        ),
      );
    const { writeAudit } = await import("../server/audit");
    await writeAudit({
      actor: context.memberEmail ?? context.userId,
      orgId: context.orgId,
      actorUserId: context.userId,
      action: "glossary.label_added",
      entityType: "thesaurus_label",
      detail: { concept: data.label, label: data.term, lang: data.lang },
    });
    return { ok: true as const };
  });
