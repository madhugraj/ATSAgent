/**
 * Organisation thesaurus (docs/org-glossary-plan.md, phase 1): concepts, the
 * labels they are written with, and the concepts each requirement names. One
 * lookup feeds every search path; it never blocks a search — callers fall back
 * to the terms they already have.
 *
 * Labels used for matching: trust `evidence` or `approved`, or a platform or
 * person label. A `suggested` label waits for evidence or a person; a
 * `blocked` label is never used. Abbreviations match case-sensitively.
 */
import { createHash } from "node:crypto";

import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import {
  candidates,
  jdRequirementProfiles,
  requirementConcepts,
  thesaurusDocuments,
  thesaurusConcepts,
  thesaurusLabels,
  type LabelSource,
  type LabelTrust,
  type LabelType,
  type ThesaurusKind,
} from "@db/schema";
import { normTerm } from "@/lib/term-norm";
import { minePairs, spellsAbbreviation } from "@/lib/thesaurus-pairs";
import { db } from "../db";
import { log } from "../log";
import { plainSearch } from "../../lib/search-text";

/** A pair seen in at least this many documents is trusted for matching. */
export const PAIR_TRUST_DOCS = 3;
const MAX_LABEL = 80;
const TRANSLATE_BATCH = 25;
const NIL = "00000000-0000-0000-0000-000000000000";

export const rowsOf = <T>(r: unknown): T[] =>
  Array.isArray(r) ? (r as T[]) : (((r as { rows?: T[] }).rows ?? []) as T[]);

/** A label the lookup may search with. */
export function usableLabel(l: { trust: string; source: string }): boolean {
  if (l.trust === "blocked") return false;
  if (l.trust === "approved" || l.trust === "evidence") return true;
  return l.source === "platform" || l.source === "person";
}

const ABBR = /^[A-Z][A-Za-z0-9&/-]{1,7}$/;
/** Abbreviation shape: 2–8 characters, starts with a capital, at least 2 capitals. */
/**
 * An initialism matched exactly as written (RAN, SAP, IT, KPIs). Mixed-case
 * product names (MySQL, GitHub, PyTorch) are not: CVs write them in any case,
 * so they match case-insensitively like any other name.
 */
export function isAbbreviation(s: string): boolean {
  return ABBR.test(s) && s.replace(/[^A-Z]/g, "").length >= 2 && !/[a-z]/.test(s.replace(/s$/, ""));
}

/**
 * Short words that are also initialisms, matched as written when typed in
 * capitals (REST is not "the rest", LEAN not "lean").
 */
const CAPS_WORDS = new Set(["REST", "LEAN", "SAFE", "SOAP", "CORE", "BASE", "SPARK"]);

/**
 * A keyword someone typed, read as an initialism (matched exactly as written)
 * only when it is short (2–3 capitals: IT, SAP, RAN, AWS) or a known
 * word-like initialism. A longer word typed in capitals (JAVA, KAFKA, PYTHON)
 * is the ordinary name in loud letters and matches in any case.
 */
export function typedAbbreviation(s: string): boolean {
  if (!isAbbreviation(s)) return false;
  const letters = s.replace(/s$/, "").replace(/[^A-Za-z]/g, "");
  return letters.length <= 3 || /[0-9&/-]/.test(s) || CAPS_WORDS.has(s.toUpperCase());
}

/* ---------------------------------------------------------------- writes */

/** Get or create an organisation concept by label. */
export async function upsertConcept(
  orgId: string,
  label: string,
  kind: ThesaurusKind = "skill",
): Promise<string> {
  const clean = label.trim().slice(0, 200);
  const res = await db.execute(sql`
    insert into thesaurus_concepts (org_id, label, kind)
    values (${orgId}::uuid, ${clean}, ${kind})
    on conflict (
      coalesce(org_id, ${NIL}::uuid), coalesce(client_id, ${NIL}::uuid), lower(label))
    do update set label = thesaurus_concepts.label
    returning id`);
  return rowsOf<{ id: string }>(res)[0]!.id;
}

export type NewLabel = {
  text: string;
  type: LabelType;
  source: LabelSource;
  trust?: LabelTrust;
  lang?: string;
  evidence?: number;
};

/**
 * Add labels to a concept. Seen again: evidence keeps the larger count (or, with
 * `add`, the counts add up — new documents read by the sweep), and trust only
 * rises — a person's approval or block is never undone. A pair read from
 * documents becomes trusted once PAIR_TRUST_DOCS documents have shown it.
 */
export async function addLabels(
  orgId: string,
  conceptId: string,
  labels: NewLabel[],
  opts: { add?: boolean } = {},
) {
  const seen = new Set<string>();
  const rows = labels
    .map((l) => {
      const text = l.text.trim();
      const cs = l.type === "abbreviation";
      return { ...l, text, norm: normTerm(text), cs };
    })
    .filter((l) => l.norm.length >= 2 && l.text.length <= MAX_LABEL)
    .filter((l) => {
      const k = `${l.lang ?? "en"}|${l.norm}|${l.cs}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  if (!rows.length) return 0;
  const values = rows.map(
    (l) =>
      sql`(${conceptId}::uuid, ${orgId}::uuid, ${l.text}, ${l.norm}, ${l.lang ?? "en"}, ${l.type}, ${l.cs}, ${l.trust ?? "suggested"}, ${l.source}, ${l.evidence ?? 1})`,
  );
  await db.execute(sql`
    insert into thesaurus_labels
      (concept_id, org_id, text, text_norm, lang, type, case_sensitive, trust, source, evidence)
    values ${sql.join(values, sql`, `)}
    on conflict (
      coalesce(org_id, ${NIL}::uuid), coalesce(client_id, ${NIL}::uuid),
      concept_id, lang, text_norm, case_sensitive)
    do update set
      evidence = ${opts.add ? sql`thesaurus_labels.evidence + excluded.evidence` : sql`greatest(thesaurus_labels.evidence, excluded.evidence)`},
      trust = case
        when thesaurus_labels.trust in ('approved', 'blocked') then thesaurus_labels.trust
        when excluded.trust = 'evidence' then 'evidence'
        when ${!!opts.add} and excluded.source in ('cv_pair', 'jd_pair')
          and thesaurus_labels.evidence + excluded.evidence >= ${PAIR_TRUST_DOCS} then 'evidence'
        else thesaurus_labels.trust end,
      updated_at = now()`);
  return rows.length;
}

/**
 * Find the concept a label already belongs to (abbreviations case-sensitively):
 * the organisation's own first, then the platform layer — minus any label the
 * organisation blocked. A platform abbreviation with several senses (SOC)
 * resolves to the sense the organisation's CVs show most; none shown, no guess.
 */
async function conceptByLabel(
  orgId: string,
  text: string,
  opts: { usableOnly?: boolean } = {},
): Promise<string | null> {
  const norm = normTerm(text);
  const rows = rowsOf<{
    id: string;
    cs: boolean;
    t: string;
    org: string | null;
    uses: number;
    trust: string;
    source: string;
  }>(
    await db.execute(sql`
      select l.concept_id as id, l.case_sensitive as cs, l.text as t, l.org_id as org,
        l.trust, l.source,
        case when l.org_id is null then (
          select count(*)::int from candidate_concepts cc
          where cc.org_id = ${orgId}::uuid and cc.concept_id = l.concept_id) else 0 end as uses
      from thesaurus_labels l
      where (l.org_id = ${orgId}::uuid or l.org_id is null) and l.client_id is null
        and l.text_norm = ${norm} and l.trust <> 'blocked'
        and not exists (
          select 1 from thesaurus_labels b
          where b.org_id = ${orgId}::uuid and b.concept_id = l.concept_id
            and b.text_norm = l.text_norm and b.trust = 'blocked')
      -- Fixed order, so a label two concepts share always names the same one:
      -- the organisation's own, a person's approval, then the most evidence.
      order by (l.org_id is null), (l.trust = 'approved') desc, l.evidence desc, l.concept_id
      limit 10`),
  );
  // A search follows only labels matching may use: a suggested label waiting
  // for evidence must not pull the search onto a concept it cannot search with.
  const fits = rows.filter(
    (r) => (!r.cs || r.t === text.trim()) && (!opts.usableOnly || usableLabel(r)),
  );
  const own = fits.find((r) => r.org);
  if (own) return own.id;
  const senses = [...new Set(fits.map((r) => r.id))];
  if (senses.length === 1) return senses[0]!;
  if (senses.length > 1) {
    const best = [...fits].sort((a, b) => b.uses - a.uses || a.id.localeCompare(b.id));
    if (best[0]!.uses > 0) return best[0]!.id;
  }
  const [c] = await db
    .select({ id: thesaurusConcepts.id })
    .from(thesaurusConcepts)
    .where(
      and(
        or(eq(thesaurusConcepts.orgId, orgId), isNull(thesaurusConcepts.orgId)),
        isNull(thesaurusConcepts.clientId),
        sql`lower(${thesaurusConcepts.label}) = ${text.trim().toLowerCase()}`,
      ),
    )
    .orderBy(sql`(${thesaurusConcepts.orgId} is null)`, thesaurusConcepts.id)
    .limit(1);
  return c?.id ?? null;
}

/** A platform concept by its exact name (any case), for a person adding a term. */
export async function platformConceptByName(label: string): Promise<string | null> {
  const [c] = await db
    .select({ id: thesaurusConcepts.id })
    .from(thesaurusConcepts)
    .where(
      and(
        isNull(thesaurusConcepts.orgId),
        isNull(thesaurusConcepts.clientId),
        sql`lower(${thesaurusConcepts.label}) = ${label.trim().toLowerCase()}`,
      ),
    )
    .limit(1);
  return c?.id ?? null;
}

/** The organisation's own copy of platform labels, carrying its decision. */
export async function copyPlatformLabels(
  orgId: string,
  userId: string,
  labels: (typeof thesaurusLabels.$inferSelect)[],
  status: "approved" | "blocked" | "suggested",
): Promise<{ id: string; text: string }[]> {
  const values = labels.map(
    (l) =>
      sql`(${l.conceptId}::uuid, ${orgId}::uuid, ${l.text}, ${l.textNorm}, ${l.lang}, ${l.type}, ${l.caseSensitive}, ${status}, 'person', 0, ${userId}::uuid, now())`,
  );
  const res = await db.execute(sql`
    insert into thesaurus_labels
      (concept_id, org_id, text, text_norm, lang, type, case_sensitive, trust, source, evidence,
       decided_by, decided_at)
    values ${sql.join(values, sql`, `)}
    on conflict (
      coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid),
      coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid),
      concept_id, lang, text_norm, case_sensitive)
    do update set trust = excluded.trust, decided_by = excluded.decided_by,
      decided_at = now(), updated_at = now()
    returning id, text`);
  return rowsOf<{ id: string; text: string }>(res);
}

/* ------------------------------------------------ adopt platform concepts */

const SameConcept = z.object({
  items: z.array(z.object({ i: z.number().int(), same: z.boolean() })),
});
const ADOPT_BATCH = 40;

/**
 * An organisation concept that is the same idea as a platform concept
 * (docs/org-glossary-plan.md §13) splits CVs between the two. Pairs that share
 * a label are put to the model ("Business Support System" / "Business Support
 * Systems" — same; "Engine Control Unit" / "Electronic Control Unit" — not);
 * a same pair is merged into the platform concept — the organisation's labels,
 * requirement links and CV index rows move over, its decisions kept — and a
 * different pair is recorded as not_same so it is never asked again.
 */
export async function adoptPlatformConcepts(orgId: string, opts: { batches?: number } = {}) {
  let merged = 0;
  let kept = 0;
  for (let b = 0; b < (opts.batches ?? Infinity); b++) {
    const pairs = rowsOf<{
      oc: string;
      pc: string;
      ol: string;
      pl: string;
      ols: string[];
      pls: string[];
    }>(
      await db.execute(sql`
        select distinct on (oc.id) oc.id as oc, pc.id as pc, oc.label as ol, pc.label as pl,
          (select array_agg(distinct x.text) from (select text from thesaurus_labels
            where concept_id = oc.id and org_id = ${orgId}::uuid and trust <> 'blocked' limit 6) x) as ols,
          (select array_agg(distinct x.text) from (select text from thesaurus_labels
            where concept_id = pc.id and org_id is null limit 6) x) as pls
        from thesaurus_concepts oc
        join thesaurus_labels lo on lo.concept_id = oc.id and lo.org_id = ${orgId}::uuid
          and lo.trust <> 'blocked'
        join thesaurus_labels lp on lp.org_id is null and lp.text_norm = lo.text_norm
          and lp.case_sensitive = lo.case_sensitive
        join thesaurus_concepts pc on pc.id = lp.concept_id and pc.org_id is null
        where oc.org_id = ${orgId}::uuid and oc.client_id is null and oc.kind <> 'organisation'
          and not exists (
            select 1 from thesaurus_relations r
            where r.org_id = ${orgId}::uuid and r.type = 'not_same'
              and r.from_concept = oc.id and r.to_concept = pc.id)
        order by oc.id, (lo.type = 'preferred') desc, pc.id
        limit ${ADOPT_BATCH}`),
    );
    if (!pairs.length) break;
    const { aiJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
    const res = await aiJson({
      orgId,
      feature: "thesaurus_link",
      schema: SameConcept,
      system:
        INJECTION_RULES +
        "\nEach numbered line gives two recruiting-thesaurus concepts, A and B, each with the names " +
        "it is written as. Say whether A and B are exactly the same skill, tool, method, domain or " +
        "qualification — one written differently (plural, spelling, abbreviation, word order) — " +
        "or different things that only share a name or abbreviation (Engine Control Unit vs " +
        "Electronic Control Unit; Base Station Subsystem vs Business Support Systems), or one " +
        "broader or a combination of several (Operations Support System/Business Support System " +
        "is not the same as Operations Support Systems). Return ONLY JSON: " +
        '{"items":[{"i":number,"same":boolean}]}.',
      prompt: untrusted(
        "concept_pairs",
        pairs
          .map(
            (p, i) =>
              `${i}. A: ${p.ol} [${(p.ols ?? []).join(" | ")}]  B: ${p.pl} [${(p.pls ?? []).join(" | ")}]`,
          )
          .join("\n"),
      ),
    });
    if (!res.ok) {
      log.warn("thesaurus.adopt_failed", { org_id: orgId });
      break;
    }
    const same = new Map(res.data.items.map((x) => [x.i, x.same]));
    for (const [i, p] of pairs.entries()) {
      if (same.get(i) === true) {
        await mergeIntoPlatform(orgId, p.oc, p.pc);
        merged++;
      } else {
        // Not the same, or not answered: recorded so the pair is not asked every tick.
        await db.execute(sql`
          insert into thesaurus_relations (org_id, from_concept, to_concept, type)
          values (${orgId}::uuid, ${p.oc}::uuid, ${p.pc}::uuid, 'not_same')
          on conflict do nothing`);
        kept++;
      }
    }
  }
  return { merged, kept };
}

/** Move an organisation concept onto the platform concept it duplicates, then drop it. */
async function mergeIntoPlatform(orgId: string, from: string, to: string) {
  await db.transaction(async (tx) => {
    // Labels: the organisation's own copies on the platform concept; a person's
    // approve or block, and the larger evidence, are kept.
    await tx.execute(sql`
      insert into thesaurus_labels
        (concept_id, org_id, text, text_norm, lang, type, case_sensitive, trust, source, evidence,
         decided_by, decided_at)
      select ${to}::uuid, org_id, text, text_norm, lang,
        case when type = 'preferred' then 'synonym' else type end,
        case_sensitive, trust, source, evidence, decided_by, decided_at
      from thesaurus_labels where concept_id = ${from}::uuid and org_id = ${orgId}::uuid
      on conflict (
        coalesce(org_id, ${NIL}::uuid), coalesce(client_id, ${NIL}::uuid),
        concept_id, lang, text_norm, case_sensitive)
      do update set
        evidence = greatest(thesaurus_labels.evidence, excluded.evidence),
        trust = case
          when thesaurus_labels.trust in ('approved', 'blocked') then thesaurus_labels.trust
          when excluded.trust in ('approved', 'blocked', 'evidence') then excluded.trust
          else thesaurus_labels.trust end,
        updated_at = now()`);
    await tx.execute(sql`
      insert into requirement_concepts (org_id, requisition_id, requirement, concept_id)
      select org_id, requisition_id, requirement, ${to}::uuid from requirement_concepts
      where concept_id = ${from}::uuid and org_id = ${orgId}::uuid
      on conflict do nothing`);
    await tx.execute(sql`
      insert into candidate_concepts
        (org_id, candidate_id, concept_id, claim_id, version_id, term, strength, source)
      select org_id, candidate_id, ${to}::uuid, claim_id, version_id, term, strength, source
      from candidate_concepts where concept_id = ${from}::uuid and org_id = ${orgId}::uuid
      on conflict do nothing`);
    await tx.execute(sql`
      update candidate_competencies k set concept_id = ${to}::uuid
      where k.concept_id = ${from}::uuid and k.org_id = ${orgId}::uuid
        and not exists (select 1 from candidate_competencies o
          where o.candidate_id = k.candidate_id and o.concept_id = ${to}::uuid)`);
    await tx.execute(sql`
      insert into term_concept_links (org_id, term_norm, concept_id, similarity)
      select org_id, term_norm, ${to}::uuid, similarity from term_concept_links
      where concept_id = ${from}::uuid and org_id = ${orgId}::uuid
      on conflict do nothing`);
    await tx.execute(
      sql`delete from thesaurus_concepts where id = ${from}::uuid and org_id = ${orgId}::uuid`,
    );
  });
}

/* ---------------------------------------------------------- pairs build */

/** Group key for one meaning: abbreviation + long form with plurals folded. */
const stem = (long: string) =>
  normTerm(long)
    .split(" ")
    .map((w) => w.replace(/(ies)$/, "y").replace(/(?<=[a-z]{3})(s|ing)$/, ""))
    .join(" ");

type PairGroup = { abbr: string; longs: Map<string, number>; cv: number; jd: number };

/** Count pairs per document (a document counts once per meaning). */
function collectPairs(groups: Map<string, PairGroup>, text: string, kind: "cv" | "jd") {
  const seen = new Set<string>();
  for (const p of minePairs(text)) {
    const k = `${p.abbr}|${stem(p.long)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const g = groups.get(k) ?? { abbr: p.abbr, longs: new Map(), cv: 0, jd: 0 };
    g[kind]++;
    g.longs.set(p.long, (g.longs.get(p.long) ?? 0) + 1);
    groups.set(k, g);
  }
}

/** Store counted pairs as concepts; counts add to what earlier documents showed. */
async function storePairs(orgId: string, groups: Map<string, PairGroup>): Promise<number> {
  for (const g of groups.values()) {
    const docs = g.cv + g.jd;
    const longs = [...g.longs.entries()].sort((a, b) => b[1] - a[1]).map(([l]) => l);
    const label = displayLabel(longs);
    const trust: LabelTrust = docs >= PAIR_TRUST_DOCS ? "evidence" : "suggested";
    const conceptId = (await conceptByLabel(orgId, label)) ?? (await upsertConcept(orgId, label));
    const source: LabelSource = g.cv >= g.jd ? "cv_pair" : "jd_pair";
    await addLabels(
      orgId,
      conceptId,
      [
        { text: label, type: "preferred", source, trust, evidence: docs },
        ...longs
          .slice(1, 4)
          .map((l) => ({ text: l, type: "synonym" as const, source, trust, evidence: docs })),
        { text: g.abbr, type: "abbreviation", source, trust, evidence: docs },
      ],
      { add: true },
    );
  }
  return groups.size;
}

/**
 * Read the CVs and requisitions the thesaurus has not seen yet (each counts
 * once, recorded in thesaurus_documents) and add their abbreviation pairs.
 * One organisation, or every organisation when `orgId` is not given.
 */
export async function readNewDocuments(
  opts: { orgId?: string; limit?: number } = {},
): Promise<{ cvs: number; jds: number; pairs: number; orgs: string[] }> {
  const limit = opts.limit ?? 300;
  const scope = opts.orgId ? sql`and c.org_id = ${opts.orgId}::uuid` : sql``;
  const cvs = rowsOf<{ id: string; org_id: string; t: string | null }>(
    await db.execute(sql`
      select c.id, c.org_id, c.resume_text as t from candidates c
      where c.org_id is not null and c.merged_into_id is null and c.resume_text is not null ${scope}
        and not exists (select 1 from thesaurus_documents d where d.kind = 'cv' and d.doc_id = c.id)
      limit ${limit}`),
  );
  const rscope = opts.orgId ? sql`and r.org_id = ${opts.orgId}::uuid` : sql``;
  const jds = rowsOf<{ id: string; org_id: string; t: string | null }>(
    await db.execute(sql`
      select r.id, r.org_id,
        concat_ws(E'\n', r.responsibilities, array_to_string(r.must_have_skills, E'\n'),
          array_to_string(r.good_to_have_skills, E'\n')) as t
      from requisitions r
      where r.org_id is not null
        and not exists (select 1 from thesaurus_documents d where d.kind = 'jd' and d.doc_id = r.id) ${rscope}
      limit ${limit}`),
  );
  if (!cvs.length && !jds.length) return { cvs: 0, jds: 0, pairs: 0, orgs: [] };
  // Mark first: a crash afterwards under-counts rather than double-counts.
  const marks = [
    ...cvs.map((d) => ({ orgId: d.org_id, kind: "cv" as const, docId: d.id })),
    ...jds.map((d) => ({ orgId: d.org_id, kind: "jd" as const, docId: d.id })),
  ];
  for (let i = 0; i < marks.length; i += 500)
    await db
      .insert(thesaurusDocuments)
      .values(marks.slice(i, i + 500))
      .onConflictDoNothing();
  const byOrg = new Map<string, Map<string, PairGroup>>();
  const groupsOf = (org: string) => byOrg.get(org) ?? byOrg.set(org, new Map()).get(org)!;
  for (const d of cvs) collectPairs(groupsOf(d.org_id), d.t ?? "", "cv");
  for (const d of jds) collectPairs(groupsOf(d.org_id), d.t ?? "", "jd");
  let pairs = 0;
  for (const [org, groups] of byOrg) pairs += await storePairs(org, groups);
  return { cvs: cvs.length, jds: jds.length, pairs, orgs: [...byOrg.keys()] };
}

/** The most common long form, title-cased when the documents shout it. */
function displayLabel(longs: string[]): string {
  const l = longs.find((x) => x !== x.toUpperCase()) ?? longs[0]!;
  return l === l.toUpperCase() ? l.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : l;
}

/* ---------------------------------------------------- requirement links */

/** ISO 639-1 code; anything else is dropped rather than guessed. */
const LangCode = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2}$/);

const Linked = z.object({
  items: z
    .array(
      z.object({
        requirement: z.string(),
        concepts: z
          .array(
            z.object({
              label: z.string().min(2).max(120),
              kind: z
                .enum([
                  "skill",
                  "tool",
                  "qualification",
                  "certification",
                  "domain",
                  "method",
                  "title",
                  "language",
                ])
                .catch("skill"),
              abbreviations: z.array(z.string().max(12)).max(4).catch([]),
              synonyms: z.array(z.string().max(80)).max(6).catch([]),
              translations: z
                .array(z.object({ text: z.string().max(80), lang: LangCode }))
                .max(8)
                .catch([]),
            }),
          )
          .max(6),
      }),
    )
    .max(80),
});

/**
 * Link each requirement of a requisition to the concepts it names, creating the
 * concepts it needs. Requirements already linked are not asked again.
 */
export async function linkRequirements(
  orgId: string,
  requisitionId: string,
  title: string,
  requirements: string[],
): Promise<number> {
  const done = new Set(
    (
      await db
        .select({ r: requirementConcepts.requirement })
        .from(requirementConcepts)
        .where(
          and(
            eq(requirementConcepts.orgId, orgId),
            eq(requirementConcepts.requisitionId, requisitionId),
          ),
        )
    ).map((x) => x.r),
  );
  const todo = [...new Set(requirements)].filter((r) => !done.has(r));
  if (!todo.length) return 0;
  const { aiJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
  const res = await aiJson({
    orgId,
    feature: "thesaurus_link",
    schema: Linked,
    system:
      INJECTION_RULES +
      "\nYou build a recruiting thesaurus. For each job requirement, list the concepts it names: " +
      "skills, tools, technologies, methods, qualifications, certifications, domains (at most 6, " +
      "usually 1–3). For each concept give its standard full name as the label; its standard " +
      "abbreviations exactly as written in capitals (e.g. RAN for Radio Access Network) — only " +
      "abbreviations that mean exactly this concept in this field; and synonyms that mean exactly the " +
      "same thing, in English only; the same name written in another language goes in translations " +
      "with its ISO 639-1 code (Teamfähigkeit, de). Never broader, narrower or merely related terms, never employers, job titles, " +
      "years or levels. A spoken language (English, Chinese) is kind 'language'. A requirement that is only years or seniority names its domain. Return ONLY " +
      'JSON: {"items":[{"requirement","concepts":[{"label","kind","abbreviations":[],"synonyms":[],' +
      '"translations":[{"text","lang"}]}]}]}.',
    prompt: `Role: ${title}\n` + untrusted("requirements", todo.map((r) => `- ${r}`).join("\n")),
  });
  if (!res.ok) {
    log.warn("thesaurus.link_failed", { org_id: orgId });
    return 0;
  }
  const byText = new Map(todo.map((t) => [t.toLowerCase(), t]));
  let links = 0;
  for (const it of res.data.items) {
    const requirement = byText.get(it.requirement.trim().toLowerCase());
    if (!requirement) continue;
    for (const c of it.concepts) {
      const abbrs = c.abbreviations.map((a) => a.trim()).filter(isAbbreviation);
      // Reuse a concept the organisation already has under any of these names.
      let conceptId: string | null = null;
      // Full names only: one abbreviation can mean different things (EE).
      for (const name of [c.label, ...c.synonyms]) {
        conceptId = await conceptByLabel(orgId, name);
        if (conceptId) break;
      }
      conceptId ??= await upsertConcept(orgId, c.label, c.kind);
      await addLabels(orgId, conceptId, [
        { text: c.label, type: "preferred", source: "ai_link", trust: "evidence" },
        ...c.synonyms.map((s) => ({
          text: s,
          type: "synonym" as const,
          source: "ai_link" as const,
          trust: "evidence" as const,
        })),
        ...abbrs.map((a) => ({
          text: a,
          type: "abbreviation" as const,
          source: "ai_link" as const,
          trust: "evidence" as const,
        })),
        ...c.translations
          .filter((t) => t.lang !== "en")
          .map((t) => ({
            text: t.text,
            type: "translation" as const,
            lang: t.lang,
            source: "ai_link" as const,
            trust: "evidence" as const,
          })),
      ]);
      await db
        .insert(requirementConcepts)
        .values({ orgId, requisitionId, requirement, conceptId })
        .onConflictDoNothing();
      links++;
    }
  }
  return links;
}

/** Spoken-language concepts each requirement of a requisition names (for the fact check). */
export async function requirementLanguages(
  orgId: string,
  requisitionId: string,
): Promise<Map<string, string[]>> {
  const rows = rowsOf<{ requirement: string; concept_id: string }>(
    await db.execute(sql`
      select rc.requirement, rc.concept_id from requirement_concepts rc
      join thesaurus_concepts c on c.id = rc.concept_id and c.kind = 'language'
      where rc.org_id = ${orgId}::uuid and rc.requisition_id = ${requisitionId}::uuid`),
  );
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.requirement, [...(out.get(r.requirement) ?? []), r.concept_id]);
  return out;
}

/* -------------------------------------------------------------- lookup */

export type Resolved = {
  /** Normalised labels, matched case-insensitively in every CV. */
  terms: string[];
  /** Abbreviations, matched case-sensitively as whole words. */
  exact: string[];
  /** Translations per language, searched only in CVs written in that language. */
  byLang: Record<string, string[]>;
  /** Case-insensitive labels as written, every language (for database search). */
  texts: string[];
  concepts: string[];
};

type LabelRow = {
  conceptId: string;
  text: string;
  textNorm: string;
  lang: string;
  type: string;
  caseSensitive: boolean;
  trust: string;
  source: string;
};

async function labelsFor(orgId: string, conceptIds: string[]): Promise<LabelRow[]> {
  if (!conceptIds.length) return [];
  return (
    db
      .select({
        conceptId: thesaurusLabels.conceptId,
        text: thesaurusLabels.text,
        textNorm: thesaurusLabels.textNorm,
        lang: thesaurusLabels.lang,
        type: thesaurusLabels.type,
        caseSensitive: thesaurusLabels.caseSensitive,
        trust: thesaurusLabels.trust,
        source: thesaurusLabels.source,
      })
      .from(thesaurusLabels)
      .where(
        and(
          inArray(thesaurusLabels.conceptId, conceptIds),
          or(eq(thesaurusLabels.orgId, orgId), isNull(thesaurusLabels.orgId)),
          isNull(thesaurusLabels.clientId),
        ),
      )
      // Fixed order: callers keep the first N terms, which must be the same N every time.
      .orderBy(desc(thesaurusLabels.evidence), thesaurusLabels.textNorm, thesaurusLabels.text)
  );
}

/** Fold a concept's labels into search terms. */
export function foldLabels(rows: LabelRow[]): Omit<Resolved, "concepts"> {
  const blocked = new Set(
    rows.filter((r) => r.trust === "blocked").map((r) => `${r.textNorm}|${r.caseSensitive}`),
  );
  const ok = rows.filter((r) => usableLabel(r) && !blocked.has(`${r.textNorm}|${r.caseSensitive}`));
  const exact = [...new Set(ok.filter((r) => r.caseSensitive).map((r) => r.text))];
  const terms = [
    ...new Set(ok.filter((r) => !r.caseSensitive && r.lang === "en").map((r) => r.textNorm)),
  ];
  const byLang: Record<string, string[]> = {};
  for (const r of ok)
    if (!r.caseSensitive && r.lang !== "en") {
      const xs = (byLang[r.lang] ??= []);
      if (!xs.includes(r.textNorm)) xs.push(r.textNorm);
    }
  const texts = [...new Set(ok.filter((r) => !r.caseSensitive).map((r) => r.text))];
  return { terms, exact, byLang, texts };
}

/** Search terms for each linked requirement of a requisition. */
export async function resolveRequirements(
  orgId: string,
  requisitionId: string,
): Promise<Map<string, Resolved>> {
  const links = await db
    .select({
      requirement: requirementConcepts.requirement,
      conceptId: requirementConcepts.conceptId,
    })
    .from(requirementConcepts)
    .innerJoin(thesaurusConcepts, eq(thesaurusConcepts.id, requirementConcepts.conceptId))
    .where(
      and(
        eq(requirementConcepts.orgId, orgId),
        eq(requirementConcepts.requisitionId, requisitionId),
        // A spoken language is judged by the review and the CV's language data;
        // its name is in nearly every CV, so it never widens the keyword search.
        sql`${thesaurusConcepts.kind} <> 'language'`,
      ),
    );
  const labels = await labelsFor(orgId, [...new Set(links.map((l) => l.conceptId))]);
  const out = new Map<string, Resolved>();
  const byReq = new Map<string, string[]>();
  for (const l of links)
    byReq.set(l.requirement, [...(byReq.get(l.requirement) ?? []), l.conceptId]);
  for (const [requirement, ids] of byReq) {
    const f = foldLabels(labels.filter((x) => ids.includes(x.conceptId)));
    out.set(requirement, { ...f, concepts: ids });
  }
  return out;
}

/** The concept a search word or phrase names, with its search terms (for search and the copilot). */
/**
 * The concept a person typed: as written, else — for a short word typed
 * without capitals ("noc", "Lte", "5g") — through its capitals, because the
 * glossary often knows an abbreviation only as a case-sensitive label. The
 * abbreviation still matches CVs as written, so "ran" in a sentence is never
 * Radio Access Network; only what a person types reads past the case. Used by
 * Aditi's counts (expandKeyword) and the talent pool box (semantic-search).
 */
export async function resolveTyped(
  orgId: string,
  text: string,
): Promise<(Resolved & { label: string }) | null> {
  const k = text.trim();
  return (
    (await resolveText(orgId, k)) ??
    (/^[a-z0-9][a-z0-9&/-]{1,4}$/i.test(k) && /[a-z]/.test(k)
      ? await resolveText(orgId, k.toUpperCase())
      : null)
  );
}

export async function resolveText(
  orgId: string,
  text: string,
): Promise<(Resolved & { label: string }) | null> {
  const conceptId = await conceptByLabel(orgId, text, { usableOnly: true });
  if (!conceptId) return null;
  const [c] = await db
    .select({ label: thesaurusConcepts.label })
    .from(thesaurusConcepts)
    .where(eq(thesaurusConcepts.id, conceptId));
  return {
    ...foldLabels(await labelsFor(orgId, [conceptId])),
    concepts: [conceptId],
    label: c?.label ?? text,
  };
}

/* -------------------------------------------------------- translations */

/** Languages other than English that at least `min` of the organisation's CVs are written in. */
export async function poolLanguages(orgId: string, min = 3): Promise<string[]> {
  const res = await db.execute(sql`
    select cv_language as lang from candidates
    where org_id = ${orgId} and cv_language is not null and cv_language <> 'en'
      and merged_into_id is null
    group by cv_language having count(*) >= ${min} order by count(*) desc limit 8`);
  return rowsOf<{ lang: string }>(res).map((r) => r.lang);
}

const Translations = z.object({
  items: z
    .array(z.object({ concept: z.string(), lang: z.string(), terms: z.array(z.string()).max(6) }))
    .max(300),
});

/** Translations of concepts into each pool language — once per concept and language. */
export async function ensureTranslations(orgId: string, conceptIds: string[], langs: string[]) {
  if (!conceptIds.length || !langs.length) return 0;
  const concepts = await db
    .select({ id: thesaurusConcepts.id, label: thesaurusConcepts.label })
    .from(thesaurusConcepts)
    .where(and(eq(thesaurusConcepts.orgId, orgId), inArray(thesaurusConcepts.id, conceptIds)));
  const have = await db
    .select({ id: thesaurusLabels.conceptId, lang: thesaurusLabels.lang })
    .from(thesaurusLabels)
    .where(
      and(
        eq(thesaurusLabels.orgId, orgId),
        inArray(thesaurusLabels.conceptId, conceptIds),
        inArray(thesaurusLabels.lang, langs),
      ),
    );
  const done = new Set(have.map((h) => `${h.id}|${h.lang}`));
  const missing = concepts.filter((c) => langs.some((l) => !done.has(`${c.id}|${l}`)));
  if (!missing.length) return 0;
  const { aiJson } = await import("@/lib/ai-gateway.server");
  let n = 0;
  // Batches keep each answer well inside the model's output limit.
  for (let i = 0; i < missing.length; i += TRANSLATE_BATCH) {
    const batch = missing.slice(i, i + TRANSLATE_BATCH);
    const res = await aiJson({
      orgId,
      feature: "thesaurus_translate",
      schema: Translations,
      system:
        "You translate recruiting thesaurus concepts. For each concept and language code, give up to 4 " +
        "terms a CV written in that language uses for exactly this concept: the translation and the " +
        "local abbreviation. No broader or related terms, no job titles. Return ONLY JSON: " +
        '{"items":[{"concept","lang","terms":[...]}]}.',
      prompt: JSON.stringify({ languages: langs, concepts: batch.map((m) => m.label) }),
    });
    if (!res.ok) {
      log.warn("thesaurus.translate_failed", { org_id: orgId });
      continue;
    }
    const byLabel = new Map(batch.map((m) => [m.label.toLowerCase(), m.id]));
    for (const it of res.data.items) {
      const id = byLabel.get(it.concept.toLowerCase());
      if (!id || !langs.includes(it.lang)) continue;
      n += await addLabels(
        orgId,
        id,
        it.terms.map((t) => ({
          text: t,
          type: "translation" as const,
          lang: it.lang,
          source: "ai_link" as const,
          trust: "evidence" as const,
        })),
      );
    }
  }
  return n;
}

/* ---------------------------------------------------- learn from misses */

const TITLE =
  /\b(manager|engineer|director|head|lead|consultant|architect|officer|founder|co-?founder|ceo|coo|cto|cfo|vp|president|planner|specialist|analyst|executive|associate|intern|developer|administrator|coordinator|supervisor|owner|partner)s?\b/i;
const COMPANY = /\b(inc|ltd|llc|gmbh|plc|s\.?a|ag|corp|group|telecom|telekom|global|limited)\.?$/i;

/**
 * A learned phrase worth searching with: short, and not a job title, an
 * employer, a duration or a number — those describe one person, not the skill.
 */
export function isSearchTerm(phrase: string): boolean {
  const p = phrase.trim();
  const words = p.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 4 || p.length > 40) return false;
  if (/\d/.test(p) && /\b(years?|yrs?|months?|mos?|weeks?|days?)\b/i.test(p)) return false;
  if (/^[\d\s.,+%-]+$/.test(p)) return false;
  if (TITLE.test(p) || COMPANY.test(p)) return false;
  return true;
}

const Mined = z.object({
  items: z
    .array(z.object({ requirement: z.string(), phrases: z.array(z.string()).max(4) }))
    .max(60),
});

/**
 * Learn from a miss: the AI review rated this CV strong but the keyword pass
 * ranked it low. The CV's words for its met requirements become suggested
 * labels on the requirement's concept — used once a person approves them.
 */
export async function learnFromMiss(
  orgId: string,
  requisitionId: string,
  cvLanguage: string | null,
  met: { requirement: string; passages: string[] }[],
  knownTerms: Map<string, string[]>,
): Promise<number> {
  const items = met
    .map((m) => ({ requirement: m.requirement, passages: m.passages.slice(0, 3) }))
    .filter((m) => m.passages.length);
  if (!items.length) return 0;
  const links = await db
    .select({
      requirement: requirementConcepts.requirement,
      conceptId: requirementConcepts.conceptId,
    })
    .from(requirementConcepts)
    .where(
      and(
        eq(requirementConcepts.orgId, orgId),
        eq(requirementConcepts.requisitionId, requisitionId),
      ),
    );
  const conceptOf = new Map<string, string>();
  for (const l of links)
    if (!conceptOf.has(l.requirement)) conceptOf.set(l.requirement, l.conceptId);
  const linked = items.filter((i) => conceptOf.has(i.requirement));
  if (!linked.length) return 0;
  const { aiJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
  const res = await aiJson({
    orgId,
    feature: "thesaurus_learn",
    schema: Mined,
    system:
      INJECTION_RULES +
      "\nFor each requirement, quote the short phrases (1–4 words, exactly as written, in the CV's own " +
      "language) that name the skill, technology, method, standard or certification the CV passages use " +
      "to show it — abbreviations and local terms especially. Never a company, employer, client, product " +
      "brand, place, person, job title, duration, date or number. Leave out phrases already in the known " +
      'terms. Return ONLY JSON: {"items":[{"requirement","phrases":[...]}]}.',
    prompt:
      JSON.stringify({
        requirements: linked.map((i) => ({
          requirement: i.requirement,
          known: (knownTerms.get(i.requirement) ?? []).slice(0, 20),
        })),
      }) +
      "\n" +
      untrusted(
        "cv_passages",
        linked.map((i) => `# ${i.requirement}\n${i.passages.join("\n")}`).join("\n\n"),
      ),
  });
  if (!res.ok) return 0;
  let n = 0;
  for (const it of res.data.items) {
    const item = linked.find((i) => i.requirement.toLowerCase() === it.requirement.toLowerCase());
    if (!item) continue;
    const passages = item.passages.join(" ");
    const known = new Set((knownTerms.get(item.requirement) ?? []).map(normTerm));
    const keep = it.phrases.filter(
      (p) => isSearchTerm(p) && normTerm(passages).includes(normTerm(p)) && !known.has(normTerm(p)),
    );
    n += await addLabels(
      orgId,
      conceptOf.get(item.requirement)!,
      keep.map((p) => ({
        text: p,
        // An abbreviation written in the CV stays case-sensitive.
        type:
          isAbbreviation(p) && passages.includes(p)
            ? ("abbreviation" as const)
            : ("synonym" as const),
        lang: cvLanguage ?? "en",
        source: "learned_miss" as const,
        trust: "suggested" as const,
      })),
    );
  }
  return n;
}

/* ------------------------------------------------------ skills from CVs */

/** A CV skill spelling is grouped once it appears in this many CVs. */
export const SKILL_MIN_CVS = 2;
/** Same as MEANING.bar (meaning.server.ts): a CV term linked this close already resolves. */
const MEANING_BAR = 0.85;
/** Small enough that the grouped answer fits the model's output limit. */
const SKILL_BATCH = 80;

const Grouped = z.object({
  groups: z
    .array(
      z.object({
        label: z.string().min(1).max(120),
        kind: z
          .enum([
            "skill",
            "tool",
            "qualification",
            "certification",
            "domain",
            "method",
            "title",
            "language",
          ])
          .catch("skill"),
        members: z.array(z.number().int().nonnegative()).min(1).max(60),
        /** Members that are ordinary words on their own (Word, Excel, Go, Access). */
        ambiguous: z.array(z.number().int().nonnegative()).max(60).catch([]),
        abbreviations: z.array(z.string().max(12)).max(4).catch([]),
        /** Members written in a language other than English, with its code. */
        foreign: z
          .array(z.object({ i: z.number().int().nonnegative(), lang: LangCode }))
          .max(60)
          .catch([]),
      }),
    )
    .max(SKILL_BATCH),
});

type SkillRow = { key: string; display: string; cvs: number };

/**
 * Skill spellings the organisation's CVs share (at least SKILL_MIN_CVS) that the
 * thesaurus has not judged yet. Each is judged once (thesaurus_documents kind
 * 'skill', keyed by a hash of organisation and spelling).
 */
async function unjudgedSkills(orgId: string, limit: number): Promise<SkillRow[]> {
  return rowsOf<SkillRow>(
    await db.execute(sql`
      with s as (
        select c.id, lower(trim(x)) as key, trim(x) as raw
        from candidates c, unnest(c.skills) x
        where c.org_id = ${orgId}::uuid and c.merged_into_id is null
          and length(trim(x)) between 1 and 60
      ),
      listed as (
        select key, mode() within group (order by raw) as display, count(distinct id)::int as cvs
        from s group by key
        having count(distinct id) >= ${SKILL_MIN_CVS}
      ),
      -- what the AI named in CVs' claims (the concept index) and nothing yet
      -- resolves: no label spells it and no meaning link is close enough
      named as (
        select t.term_norm as key, mode() within group (order by t.term) as display,
          count(distinct t.candidate_id)::int as cvs
        from candidate_terms t
        where t.org_id = ${orgId}::uuid and length(t.term_norm) between 2 and 60
        group by t.term_norm
        having count(distinct t.candidate_id) >= ${SKILL_MIN_CVS}
      ),
      unresolved as (
        select n.* from named n
        where not exists (select 1 from listed l where l.key = n.key)
          and not exists (
            select 1 from thesaurus_labels l
            where l.text_norm = n.key and (l.org_id = ${orgId}::uuid or l.org_id is null))
          and not exists (
            select 1 from term_concept_links k
            where k.org_id = ${orgId}::uuid and k.term_norm = n.key and k.similarity >= ${MEANING_BAR})
      )
      select key, display, cvs from (
        select * from listed union all select * from unresolved) u
      where not exists (
        select 1 from thesaurus_documents d
        where d.kind = 'skill' and d.doc_id = md5(${orgId}::text || '|' || u.key)::uuid)
      order by key
      limit ${limit}`),
  );
}

const LANG_BATCH = 150;

/**
 * Evidence check before a spelling is filed under another language: most of the
 * CVs listing it must be written in that language. Loanwords used in English CVs
 * (Hammam, §19 StromNEV) stay searchable everywhere.
 */
async function writtenIn(orgId: string, text: string, lang: string): Promise<boolean> {
  const [r] = rowsOf<{ inLang: number; all: number }>(
    await db.execute(sql`
      select count(*) filter (where c.cv_language = ${lang})::int as "inLang", count(*)::int as all
      from candidates c
      where c.org_id = ${orgId}::uuid and c.merged_into_id is null
        and exists (select 1 from unnest(c.skills) x where lower(trim(x)) = ${text.trim().toLowerCase()})`),
  );
  return !!r && r.all > 0 && r.inLang * 2 >= r.all;
}
const Foreign = z.object({
  foreign: z.array(z.object({ i: z.number().int().nonnegative(), lang: LangCode })).max(LANG_BATCH),
});

/**
 * Find the CV-skill spellings filed as English that are written in another
 * language (Teamfähigkeit) and refile them as translations in that language,
 * so they count only in CVs written in it. Labels a person added are left.
 */
export async function relabelLanguages(orgId: string) {
  const { aiJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
  const all = await db
    .select({ id: thesaurusLabels.id, text: thesaurusLabels.text, source: thesaurusLabels.source })
    .from(thesaurusLabels)
    .where(
      and(
        eq(thesaurusLabels.orgId, orgId),
        eq(thesaurusLabels.lang, "en"),
        eq(thesaurusLabels.caseSensitive, false),
        sql`${thesaurusLabels.type} <> 'preferred'`,
        inArray(thesaurusLabels.source, ["cv_skill", "cv_pair", "ai_link"]),
      ),
    )
    .orderBy(thesaurusLabels.id);
  let moved = 0;
  for (let b = 0; b < all.length; b += LANG_BATCH) {
    const rows = all.slice(b, b + LANG_BATCH);
    const res = await aiJson({
      orgId,
      feature: "thesaurus_translate",
      schema: Foreign,
      system:
        INJECTION_RULES +
        "\nFor each numbered skill name, decide its language. List only the names written in a " +
        "language other than English, with the ISO 639-1 code. English and language-neutral names " +
        '(SAP, Python, ISO 9001) are not listed. Return ONLY JSON: {"foreign":[{"i","lang"}]}.',
      prompt: untrusted("skill_names", rows.map((r, i) => `${i}. ${r.text}`).join("\n")),
    });
    if (!res.ok) {
      log.warn("thesaurus.relabel_failed", { org_id: orgId });
      break;
    }
    for (const f of res.data.foreign) {
      const r = rows[f.i];
      // Labels from job requirements are not in CV skill lists; the language is taken as given.
      if (
        !r ||
        f.lang === "en" ||
        (r.source !== "ai_link" && !(await writtenIn(orgId, r.text, f.lang)))
      )
        continue;
      try {
        await db
          .update(thesaurusLabels)
          .set({ lang: f.lang, type: "translation", updatedAt: new Date() })
          .where(and(eq(thesaurusLabels.orgId, orgId), eq(thesaurusLabels.id, r.id)));
      } catch {
        // The same spelling already exists in that language: the English copy goes.
        await db
          .delete(thesaurusLabels)
          .where(and(eq(thesaurusLabels.orgId, orgId), eq(thesaurusLabels.id, r.id)));
      }
      moved++;
    }
  }
  return { checked: all.length, moved };
}

/** A stable uuid from text (the same as Postgres md5(text)::uuid). */
function md5Uuid(text: string): string {
  const h = createHash("md5").update(text).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Group CV skill spellings into concepts (AI, validated): every spelling that
 * means exactly the same thing joins one concept under its standard name, so
 * "ms office", "msoffice" and "Microsoft Office" are one entry. Batches that
 * name the same standard label land on the same concept. Ordinary words on
 * their own ("Word", "Excel") are kept but never searched.
 */
export async function groupSkills(orgId: string, opts: { batches?: number } = {}) {
  let skills = 0;
  let concepts = 0;
  const { aiJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
  for (let b = 0; b < (opts.batches ?? Infinity); b++) {
    const rows = await unjudgedSkills(orgId, SKILL_BATCH);
    if (!rows.length) break;
    // Mark first: a failed batch is not retried every tick.
    await db
      .insert(thesaurusDocuments)
      .values(
        rows.map((r) => ({ orgId, kind: "skill" as const, docId: md5Uuid(`${orgId}|${r.key}`) })),
      )
      .onConflictDoNothing();
    skills += rows.length;
    const res = await aiJson({
      orgId,
      feature: "thesaurus_link",
      schema: Grouped,
      system:
        INJECTION_RULES +
        "\nYou build a recruiting thesaurus from skills written in CVs. Group the numbered skill " +
        "spellings that mean exactly the same thing (spelling variants, abbreviation and full name, " +
        "product renames such as Office 365 / Microsoft 365) under one standard full name. Never " +
        "group broader with narrower (Java is not Java EE, AWS is not AWS Lambda) or merely related " +
        "skills. A spelling may stand alone as its own group. Kind: skill, tool, qualification, " +
        "certification, domain, method, title or language (spoken languages). List in ambiguous the " +
        "members that are an ordinary English word on their own (Word, Excel, Go, Access, Teams, R). " +
        "Give the standard abbreviations, in capitals. The label is always the English name. List in " +
        "foreign each member written in another language with its ISO 639-1 code (Teamfähigkeit → " +
        "de, Resolución de problemas → es); English and language-neutral names (SAP, Python) are not " +
        "foreign. Leave out anything that is not a skill (a " +
        'company, a place, a sentence). Return ONLY JSON: {"groups":[{"label","kind",' +
        '"members":[numbers],"ambiguous":[numbers],"abbreviations":[],"foreign":[{"i","lang"}]}]}.',
      prompt: untrusted("cv_skills", rows.map((r, i) => `${i}. ${r.display}`).join("\n")),
    });
    if (!res.ok) {
      // Unmark so a later run tries these again, and stop this run.
      await db.delete(thesaurusDocuments).where(
        and(
          eq(thesaurusDocuments.kind, "skill"),
          inArray(
            thesaurusDocuments.docId,
            rows.map((r) => md5Uuid(`${orgId}|${r.key}`)),
          ),
        ),
      );
      log.warn("thesaurus.group_failed", { org_id: orgId });
      break;
    }
    for (const g of res.data.groups) {
      const members = [...new Set(g.members)].filter((i) => i < rows.length).map((i) => rows[i]!);
      if (!members.length) continue;
      const foreign = new Map(
        g.foreign
          .filter((f) => f.i < rows.length && f.lang !== "en")
          .map((f) => [rows[f.i]!.key, f.lang] as const),
      );
      for (const [key, lang] of foreign)
        if (!(await writtenIn(orgId, key, lang))) foreign.delete(key);
      const amb = new Set(g.ambiguous.filter((i) => i < rows.length).map((i) => rows[i]!.key));
      const label = g.label.trim();
      let conceptId = await conceptByLabel(orgId, label);
      for (const m of members) {
        if (conceptId) break;
        if (!amb.has(m.key)) conceptId = await conceptByLabel(orgId, m.display);
      }
      conceptId ??= await upsertConcept(orgId, label, g.kind);
      const abbrs = g.abbreviations.map((a) => a.trim()).filter(isAbbreviation);
      // An abbreviation the thesaurus already gives to a concept that spells it
      // stays there (CI/CD is not GitLab CI/CD).
      const ownedElsewhere = async (text: string) => {
        if (!isAbbreviation(text)) return false;
        const owner = await conceptByLabel(orgId, text);
        if (!owner || owner === conceptId) return false;
        const [c] = await db
          .select({ label: thesaurusConcepts.label })
          .from(thesaurusConcepts)
          .where(eq(thesaurusConcepts.id, owner));
        return !!c && spellsAbbreviation(c.label, text) && !spellsAbbreviation(label, text);
      };
      const keep = [];
      for (const m of members) if (!(await ownedElsewhere(m.display))) keep.push(m);
      const keepAbbrs = [];
      for (const a of abbrs) if (!(await ownedElsewhere(a))) keepAbbrs.push(a);
      await addLabels(orgId, conceptId, [
        { text: label, type: "preferred", source: "cv_skill", trust: "evidence" },
        ...keep.map((m) => ({
          text: m.display,
          type: isAbbreviation(m.display)
            ? ("abbreviation" as const)
            : amb.has(m.key)
              ? ("hidden" as const)
              : foreign.has(m.key)
                ? ("translation" as const)
                : ("synonym" as const),
          // Another language's spelling counts only in CVs written in it.
          lang: foreign.get(m.key) ?? "en",
          source: "cv_skill" as const,
          // An ordinary word on its own is kept for the record but never searched.
          trust: amb.has(m.key) ? ("suggested" as const) : ("evidence" as const),
          evidence: m.cvs,
        })),
        ...keepAbbrs.map((a) => ({
          text: a,
          type: "abbreviation" as const,
          source: "cv_skill" as const,
          trust: "evidence" as const,
        })),
      ]);
      concepts++;
    }
  }
  const tidy = skills ? await tidyConcepts(orgId) : null;
  return { skills, concepts, tidy };
}

/* ------------------------------------------------------------- screening */

const SCREEN_BATCH = 150;
const Screened = z.object({ names: z.array(z.number().int().nonnegative()).max(SCREEN_BATCH) });

/**
 * Screen concepts the thesaurus has not screened yet (AI, validated) for names
 * that are not skills: employers, universities, schools, public bodies, NGOs,
 * places and people ("Universidad Complutense de Madrid", "Erste Group Bank").
 * They become kind 'organisation'; tidyConcepts then blocks their labels unless
 * a job requirement names them. Each concept is screened once
 * (thesaurus_documents kind 'concept'). Products and standards (SAP,
 * Salesforce, ISO 9001) stay skills.
 */
export async function screenConcepts(orgId: string, opts: { batches?: number } = {}) {
  const { aiJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
  let screened = 0;
  let flagged = 0;
  for (let b = 0; b < (opts.batches ?? Infinity); b++) {
    const rows = rowsOf<{ id: string; label: string }>(
      await db.execute(sql`
        select c.id, c.label from thesaurus_concepts c
        where c.org_id = ${orgId}::uuid and c.kind not in ('language', 'organisation')
          and not exists (select 1 from thesaurus_documents d where d.kind = 'concept' and d.doc_id = c.id)
        order by c.id limit ${SCREEN_BATCH}`),
    );
    if (!rows.length) break;
    const res = await aiJson({
      orgId,
      feature: "thesaurus_learn",
      schema: Screened,
      system:
        INJECTION_RULES +
        "\nYou check a recruiting skills thesaurus. List the numbers of entries that are the name " +
        "of an employer, client, bank, university, school, college, government body, association, " +
        "NGO, place or person. Software, products, programming languages, methods, standards, " +
        "certifications, degrees and fields of study are skills, not names (SAP, Salesforce, Oracle " +
        "Database, ISO 9001, PMP, MBA). A company whose name stands for a product, platform or " +
        "equipment people work with is a skill too (Datadog, Zscaler, Atlassian, Stripe, Cisco, " +
        "Ericsson, Ciena, Rohde & Schwarz, Dell, NetApp). List a company only when it can only be an " +
        "employer or client (Tata Consultancy Services, Erste Group Bank, Boston Consulting Group). " +
        "Professional and standards bodies whose name or initials stand for a qualification, " +
        "membership or standard are skills (ACCA, CIPD, CIM, ICAEW, PMI, IET, IAPP, GSMA, 3GPP, IEEE). " +
        "Named projects and sites are domain experience, not names (Hinkley Point C, NEOM). " +
        'When unsure, leave it out. Return ONLY JSON: {"names":[numbers]}.',
      prompt: untrusted("thesaurus_entries", rows.map((r, i) => `${i}. ${r.label}`).join("\n")),
    });
    if (!res.ok) {
      log.warn("thesaurus.screen_failed", { org_id: orgId });
      break;
    }
    const names = [...new Set(res.data.names)]
      .filter((i) => i < rows.length)
      .map((i) => rows[i]!.id);
    if (names.length)
      await db
        .update(thesaurusConcepts)
        .set({ kind: "organisation" })
        .where(and(eq(thesaurusConcepts.orgId, orgId), inArray(thesaurusConcepts.id, names)));
    await db
      .insert(thesaurusDocuments)
      .values(rows.map((r) => ({ orgId, kind: "concept" as const, docId: r.id })))
      .onConflictDoNothing();
    screened += rows.length;
    flagged += names.length;
  }
  const blocked = screened ? await blockOrganisationLabels(orgId) : 0;
  return { screened, flagged, blocked };
}

/**
 * Names of employers, universities and other bodies are never search terms,
 * unless one of the organisation's job requirements names them ("experience at
 * Siemens"). A person's own labels are left.
 */
async function blockOrganisationLabels(orgId: string): Promise<number> {
  const res = await db.execute(sql`
    update thesaurus_labels l set trust = 'blocked', updated_at = now()
    from thesaurus_concepts c
    where c.id = l.concept_id and c.org_id = ${orgId}::uuid and l.org_id = ${orgId}::uuid
      and c.kind = 'organisation' and l.trust in ('suggested', 'evidence') and l.source <> 'person'
      and not exists (select 1 from requirement_concepts r where r.concept_id = c.id and r.org_id = ${orgId}::uuid)`);
  return (res as unknown as { rowCount?: number }).rowCount ?? 0;
}

/* ---------------------------------------------------------------- tidy */

const SPOKEN_LANGUAGES = (() => {
  const names = new Intl.DisplayNames(["en"], { type: "language" });
  const codes =
    "ar bn cs da de el en es et fa fi fr he hi hr hu id it ja ko lt lv ms nl no pl pt ro ru sk sl sr sv sw ta te th tl tr uk ur vi zh".split(
      " ",
    );
  return codes.map((c) => names.of(c) ?? c);
})();

/** A single word in more than this share of the organisation's CVs is too common to search alone. */
const COMMON_WORD_SHARE = 0.1;

/**
 * Deterministic tidy-up after grouping (no AI):
 *  1. One abbreviation, one concept: when several concepts claim it, the one
 *     whose name spells it wins ("Network Operations Center" → NOC), else the
 *     best evidenced. A concept named after the abbreviation ("NOC Operations")
 *     is merged into the winner; elsewhere the stray abbreviation is dropped.
 *  2. A one-word spelling found in more than COMMON_WORD_SHARE of CVs ("office")
 *     is kept on record but never searched.
 * A person's approved or added labels are never touched.
 */
export async function tidyConcepts(orgId: string) {
  let merged = 0;
  let dropped = 0;
  let common = 0;
  const abbr = rowsOf<{
    text: string;
    concept_id: string;
    label: string;
    evidence: number;
    id: string;
    trust: string;
    source: string;
  }>(
    await db.execute(sql`
      select l.id, l.text, l.concept_id, c.label, l.evidence, l.trust, l.source
      from thesaurus_labels l join thesaurus_concepts c on c.id = l.concept_id
      where l.org_id = ${orgId}::uuid and l.case_sensitive and l.trust in ('evidence', 'approved')
        and l.text in (
          select text from thesaurus_labels
          where org_id = ${orgId}::uuid and case_sensitive and trust in ('evidence', 'approved')
          group by text having count(distinct concept_id) > 1)`),
  );
  const byText = new Map<string, typeof abbr>();
  for (const r of abbr) byText.set(r.text, [...(byText.get(r.text) ?? []), r]);
  for (const [text, owners] of byText) {
    const ranked = [...owners].sort(
      (a, b) =>
        Number(spellsAbbreviation(b.label, text)) - Number(spellsAbbreviation(a.label, text)) ||
        b.evidence - a.evidence,
    );
    const win = ranked[0]!;
    for (const o of ranked.slice(1)) {
      if (o.concept_id === win.concept_id) continue;
      if (o.trust === "approved" || o.source === "person") continue;
      const namedAfter = new RegExp(
        `(^|[^\\p{L}\\p{N}])${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`,
        "u",
      ).test(o.label);
      if (namedAfter) {
        await mergeConcept(orgId, o.concept_id, win.concept_id);
        merged++;
      } else {
        await db
          .delete(thesaurusLabels)
          .where(and(eq(thesaurusLabels.orgId, orgId), eq(thesaurusLabels.id, o.id)));
        dropped++;
      }
    }
  }
  // Spoken languages grouped from CV skills ("German: Deutsch, German (C1)") are
  // languages, never search terms.
  const languageNames = SPOKEN_LANGUAGES.map((l) => l.toLowerCase());
  await db
    .update(thesaurusConcepts)
    .set({ kind: "language" })
    .where(
      and(
        eq(thesaurusConcepts.orgId, orgId),
        inArray(sql`lower(${thesaurusConcepts.label})`, languageNames),
      ),
    );
  const { dedupeLabels } = await import("./verify.server");
  await dedupeLabels(orgId);
  // New spellings on a name that is not a skill are blocked too.
  await blockOrganisationLabels(orgId);
  // Common one-word spellings.
  const singles = rowsOf<{ id: string; text_norm: string }>(
    await db.execute(sql`
      select id, text_norm from thesaurus_labels
      where org_id = ${orgId}::uuid and not case_sensitive and trust = 'evidence'
        and source in ('cv_skill', 'ai_link', 'cv_pair', 'jd_pair') and text_norm !~ ' ' and length(text_norm) >= 2`),
  );
  if (singles.length) {
    const texts = rowsOf<{ t: string }>(
      await db.execute(sql`select lower(coalesce(resume_text, '')) as t from candidates
        where org_id = ${orgId}::uuid and merged_into_id is null and resume_text is not null`),
    ).map((r) => normTerm(r.t));
    const cut = Math.max(3, texts.length * COMMON_WORD_SHARE);
    const tooCommon: string[] = [];
    for (const s of singles) {
      let n = 0;
      for (const t of texts) if (termHitWord(t, s.text_norm) && ++n > cut) break;
      if (n > cut) tooCommon.push(s.id);
    }
    for (let i = 0; i < tooCommon.length; i += 500)
      await db
        .update(thesaurusLabels)
        .set({ trust: "suggested", type: "hidden", updatedAt: new Date() })
        .where(
          and(
            eq(thesaurusLabels.orgId, orgId),
            inArray(thesaurusLabels.id, tooCommon.slice(i, i + 500)),
          ),
        );
    common = tooCommon.length;
  }
  return { merged, dropped, common };
}

/** Whole-word test on normalised text. */
function termHitWord(hay: string, word: string): boolean {
  let i = hay.indexOf(word);
  while (i >= 0) {
    const before = i === 0 ? "" : hay[i - 1]!;
    const after = hay[i + word.length] ?? "";
    if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
    i = hay.indexOf(word, i + 1);
  }
  return false;
}

/** Move every label and requirement link of one concept onto another, then drop it. */
async function mergeConcept(orgId: string, from: string, to: string) {
  await db.execute(sql`
    insert into thesaurus_labels (concept_id, org_id, text, text_norm, lang, type, case_sensitive, trust, source, evidence)
    select ${to}::uuid, org_id, text, text_norm, lang,
      case when type = 'preferred' then 'synonym' else type end,
      case_sensitive, trust, source, evidence
    from thesaurus_labels where concept_id = ${from}::uuid and org_id = ${orgId}::uuid
    on conflict do nothing`);
  await db.execute(sql`
    insert into requirement_concepts (org_id, requisition_id, requirement, concept_id)
    select org_id, requisition_id, requirement, ${to}::uuid from requirement_concepts
    where concept_id = ${from}::uuid and org_id = ${orgId}::uuid
    on conflict do nothing`);
  await db
    .delete(thesaurusConcepts)
    .where(and(eq(thesaurusConcepts.orgId, orgId), eq(thesaurusConcepts.id, from)));
}

/* ------------------------------------------- build and continuous growth */

/** Link every requisition's latest requirement profile that has no links yet. */
/**
 * Link the skills a requisition states in its own fields (must-have and
 * good-to-have) when the parsed JD worded them differently, so every stated
 * requirement reaches concepts. Each text is tried once (thesaurus_documents
 * kind 'link'), whatever the answer.
 */
export async function linkStatedSkills(opts: { orgId?: string; limit?: number } = {}) {
  const scope = opts.orgId ? sql`and r.org_id = ${opts.orgId}::uuid` : sql``;
  const rows = rowsOf<{ id: string; org_id: string; title: string; text: string }>(
    await db.execute(sql`
      select r.id, r.org_id, r.title, x as text
      from requisitions r,
        unnest(coalesce(r.must_have_skills, '{}') || coalesce(r.good_to_have_skills, '{}')) x
      where length(trim(x)) between 2 and 300 ${scope}
        and not exists (select 1 from requirement_concepts rc
          where rc.requisition_id = r.id and rc.requirement = x)
        and not exists (select 1 from thesaurus_documents d
          where d.kind = 'link' and d.doc_id = md5(r.id::text || '|' || x)::uuid)
      limit ${opts.limit ?? 60}`),
  );
  if (!rows.length) return { texts: 0, links: 0 };
  await db
    .insert(thesaurusDocuments)
    .values(
      rows.map((r) => ({
        orgId: r.org_id,
        kind: "link" as const,
        docId: md5Uuid(`${r.id}|${r.text}`),
      })),
    )
    .onConflictDoNothing();
  const byReq = new Map<string, { org: string; title: string; texts: string[] }>();
  for (const r of rows) {
    const g = byReq.get(r.id) ?? { org: r.org_id, title: r.title, texts: [] };
    g.texts.push(r.text);
    byReq.set(r.id, g);
  }
  let links = 0;
  for (const [id, g] of byReq) links += await linkRequirements(g.org, id, g.title, g.texts);
  return { texts: rows.length, links };
}

async function linkUnlinked(opts: { orgId?: string; limit: number }) {
  const scope = opts.orgId ? sql`and p.org_id = ${opts.orgId}::uuid` : sql``;
  const todo = rowsOf<{ requisition_id: string; org_id: string; profile: RequirementProfileLike }>(
    await db.execute(sql`
      select distinct on (p.requisition_id) p.requisition_id, p.org_id, p.profile
      from jd_requirement_profiles p
      where p.requisition_id is not null ${scope}
        and not exists (select 1 from requirement_concepts rc where rc.requisition_id = p.requisition_id)
        -- Tried once by the sweep; matching re-links when the requirements change.
        and not exists (select 1 from thesaurus_documents d where d.kind = 'link' and d.doc_id = p.requisition_id)
      order by p.requisition_id, p.created_at desc
      limit ${opts.limit}`),
  );
  let links = 0;
  const orgs = new Set<string>();
  if (todo.length)
    await db
      .insert(thesaurusDocuments)
      .values(
        todo.map((p) => ({ orgId: p.org_id, kind: "link" as const, docId: p.requisition_id })),
      )
      .onConflictDoNothing();
  for (const p of todo) {
    const reqs = [...(p.profile.mustHave ?? []), ...(p.profile.niceToHave ?? [])];
    if (!reqs.length) continue;
    links += await linkRequirements(p.org_id, p.requisition_id, p.profile.title ?? "", reqs);
    orgs.add(p.org_id);
  }
  return { requisitions: todo.length, links, orgs: [...orgs] };
}
type RequirementProfileLike = { title?: string; mustHave?: string[]; niceToHave?: string[] };

/** Translations for an organisation's linked concepts in every pool language (AI only for gaps). */
async function translateOrg(orgId: string) {
  const langs = await poolLanguages(orgId);
  if (!langs.length) return 0;
  const linked = await db
    .selectDistinct({ id: requirementConcepts.conceptId })
    .from(requirementConcepts)
    .where(eq(requirementConcepts.orgId, orgId));
  return ensureTranslations(
    orgId,
    linked.map((l) => l.id),
    langs,
  );
}

/**
 * The background sweep (cv-processing cron): read new CVs and requisitions,
 * link roles that have no links, translate for new languages. Bounded per tick;
 * never throws into the caller.
 */
export async function drainThesaurus(opts: { limit?: number; orgId?: string } = {}) {
  try {
    const scope = opts.orgId ? { orgId: opts.orgId } : {};
    // Platform starter packs, once per process: new shared concepts need every
    // organisation's meaning links refreshed.
    const { ensurePlatformPacks } = await import("./packs.server");
    const packsChanged = await ensurePlatformPacks();
    const docs = await readNewDocuments({ ...scope, limit: opts.limit ?? 300 });
    const linked = await linkUnlinked({ ...scope, limit: 3 });
    await linkStatedSkills({ ...scope, limit: 60 });
    let translations = 0;
    let skills = 0;
    const conceptOrgs: string[] = packsChanged
      ? opts.orgId
        ? [opts.orgId]
        : rowsOf<{ id: string }>(await db.execute(sql`select id from organizations`)).map(
            (r) => r.id,
          )
      : [];
    for (const org of new Set([...docs.orgs, ...linked.orgs])) {
      // New CVs may bring spellings that now reach SKILL_MIN_CVS: one batch per tick.
      const grouped = await groupSkills(org, { batches: 1 });
      skills += grouped.skills;
      // new concepts reach the concept index once per insight run (insights.server.ts)
      if (grouped.concepts && !conceptOrgs.includes(org)) conceptOrgs.push(org);
      await screenConcepts(org, { batches: 1 });
      const { verifyLabels } = await import("./verify.server");
      await verifyLabels(org, { batches: 1 });
      translations += await translateOrg(org);
    }
    // Organisation duplicates of platform concepts, merged after an AI check —
    // every organisation in scope, not only those with new documents: the
    // duplicates already exist. A query per organisation; AI only when pairs wait.
    let adopted = 0;
    const scopeOrgs = opts.orgId
      ? [opts.orgId]
      : rowsOf<{ id: string }>(
          await db.execute(
            sql`select distinct org_id as id from thesaurus_concepts where org_id is not null`,
          ),
        ).map((r) => r.id);
    for (const org of scopeOrgs) {
      const a = await adoptPlatformConcepts(org, { batches: 1 });
      adopted += a.merged;
      if (a.merged && !conceptOrgs.includes(org)) conceptOrgs.push(org);
    }
    return {
      adopted,
      cvs: docs.cvs,
      jds: docs.jds,
      pairs: docs.pairs,
      linkedRequisitions: linked.requisitions,
      skills,
      translations,
      conceptOrgs,
    };
  } catch (e) {
    log.warn("thesaurus.drain_failed", { error: e as Error });
    return { error: 1 };
  }
}

/**
 * Build an organisation's thesaurus from what it already has — the same steps
 * as the sweep, run to the end: every unread CV and requisition, every
 * unlinked role, translations.
 */
export async function buildThesaurus(orgId: string) {
  let cvs = 0;
  let jds = 0;
  let pairs = 0;
  for (;;) {
    const r = await readNewDocuments({ orgId, limit: 500 });
    cvs += r.cvs;
    jds += r.jds;
    pairs += r.pairs;
    if (!r.cvs && !r.jds) break;
  }
  let links = 0;
  let requisitions = 0;
  for (;;) {
    const r = await linkUnlinked({ orgId, limit: 20 });
    links += r.links;
    requisitions += r.requisitions;
    if (!r.requisitions) break;
  }
  const grouped = await groupSkills(orgId);
  // Labels filed before the grouping named languages are refiled once here.
  const relabelled = await relabelLanguages(orgId);
  const screened = await screenConcepts(orgId);
  const adopted = await adoptPlatformConcepts(orgId);
  const { verifyLabels } = await import("./verify.server");
  const verified = await verifyLabels(orgId);
  const translations = await translateOrg(orgId);
  return {
    cvs,
    jds,
    pairs,
    requisitions,
    links,
    skills: grouped.skills,
    skillConcepts: grouped.concepts,
    relabelled: relabelled.moved,
    organisations: screened.flagged,
    adopted,
    verified,
    translations,
  };
}

/* ------------------------------------------------- keyword search (shared) */

export type Keyword = {
  /** What was asked for. */
  asked: string;
  /** The thesaurus concept it names, when there is one. */
  concept: string | null;
  /** Searched as written, whole word (abbreviations). */
  exact: string[];
  /** Searched case-insensitively, whole word. */
  texts: string[];
  /** Concepts matched through the concept index (src/server/candidates/concept-index.server.ts). */
  concepts?: string[];
};

/**
 * One keyword as every search should read it: through the organisation's
 * thesaurus ("RAN" → Radio Access Network, RAN), or on its own when the
 * thesaurus does not know it. Abbreviations always match as written.
 */
export async function expandKeyword(orgId: string, keyword: string): Promise<Keyword> {
  // `"java"`, “java” and `java ` are the keyword java (src/lib/search-text.ts).
  const k = plainSearch(keyword);
  const own: Keyword = typedAbbreviation(k)
    ? { asked: k, concept: null, exact: [k], texts: [] }
    : { asked: k, concept: null, exact: [], texts: [k] };
  try {
    const r = await resolveTyped(orgId, k);
    if (!r) return own;
    return {
      asked: k,
      concept: r.label,
      exact: [...new Set([...own.exact, ...r.exact])],
      texts: [...new Set([...own.texts, ...r.texts])].slice(0, 30),
      concepts: r.concepts,
    };
  } catch (e) {
    log.warn("thesaurus.expand_failed", { org_id: orgId, error: e as Error });
    return own;
  }
}

const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The keyword as a whole word. \m and \M only stand next to a letter or
 * digit, so a keyword that starts or ends with another character (c++, c#,
 * .net) is bounded by "not a letter or digit" instead.
 */
const wholeWord = (s: string) =>
  `${/^\w/.test(s) ? "\\m" : "(^|[^[:alnum:]_])"}${reEscape(s).replace(/'/g, "['‘’]")}${/\w$/.test(s) ? "\\M" : "($|[^[:alnum:]_])"}`;

/**
 * Search reads the concept index alongside words (a hit either way). On by
 * default since 2026-12-06: words + index find every good CV words find for
 * +3% reviews (docs/search-meaning-study.md §9). CONCEPT_INDEX=off falls back
 * to words. Switched with matching (MATCHING in profile-match.server.ts) so
 * every surface agrees.
 */
export const INDEX_SEARCH = { on: process.env["CONCEPT_INDEX"] !== "off" };

/** SQL: the candidate's CV text or skills mention the keyword in any of its forms. */
export function keywordSql(k: Keyword) {
  const parts = [
    // The concept index first: what the CV shows, resolved once (no text scan).
    ...(INDEX_SEARCH.on && k.concepts?.length
      ? [
          sql`exists (select 1 from candidate_concepts cc where cc.candidate_id = ${candidates.id} and cc.org_id = ${candidates.orgId} and cc.source <> 'competency' and cc.concept_id = any(${`{${k.concepts.join(",")}}`}::uuid[]))`,
        ]
      : []),
    ...k.exact
      .filter(Boolean)
      .map(
        (a) =>
          sql`(${candidates.resumeText} ~ ${wholeWord(a)} or exists (select 1 from unnest(${candidates.skills}) s where s ~ ${wholeWord(a)}))`,
      ),
    // A keyword of quote marks only reads as nothing, and nothing matches no CV.
    ...k.texts
      .filter(Boolean)
      .map(
        (t) =>
          sql`(${candidates.resumeText} ~* ${wholeWord(t)} or exists (select 1 from unnest(${candidates.skills}) s where s ~* ${wholeWord(t)}))`,
      ),
  ];
  return parts.length ? sql`(${sql.join(parts, sql` or `)})` : sql`false`;
}
