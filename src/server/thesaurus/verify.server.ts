/**
 * Low-confidence label check (docs/org-glossary-plan.md §6) — a background step,
 * never part of a live search.
 *
 * A label is low-confidence while it is `suggested`: mostly abbreviation pairs
 * written out in only one or two CVs ("Active Antenna Units (AAU)"). Each such
 * concept is checked once against three kinds of evidence:
 *
 *  1. Pool — do CVs that use the abbreviation alone list the same kind of skills
 *     as CVs that write the full name? If not, the abbreviation means something
 *     else there.
 *  2. AI review — when a requirement is linked to the concept, are the CVs that
 *     carry it rated good about as often as others?
 *  3. Web — does the abbreviation stand for that name in industry, is it
 *     something a recruiter searches, and what else does it commonly mean? Only
 *     the terms are sent, never CV text.
 *
 * Fixed rules then promote (`evidence`), block (not a search term) or leave the
 * label for the HR head, with a one-line note saying why. Labels a person has
 * decided, and hidden ordinary words, are never touched. Every change is
 * guarded by the recall gate (scripts/thesaurus-recall.ts).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { thesaurusLabels } from "@db/schema";
import { db } from "../db";
import { log } from "../log";
import { rowsOf } from "./thesaurus.server";

/** Concepts per web research call. */
export const VERIFY_BATCH = 15;
/** Below this many abbreviation-only CVs there is no ambiguity in the pool to test. */
export const AMBIGUOUS_MIN_CVS = 3;
/** Skill-profile similarity at which abbreviation-only CVs count as the same meaning. */
export const SAME_MEANING_SIMILARITY = 0.2;

const Research = z.object({
  items: z
    .array(
      z.object({
        i: z.number().int().nonnegative(),
        standard: z.boolean(),
        category: z.enum(["skill", "experience", "not_searchable"]),
        otherMeanings: z.array(z.string().max(80)).max(5).catch([]),
        note: z.string().max(200).catch(""),
        /** "Also written" names that are not the same thing (Oracle SQL for SQL). */
        notSame: z
          .array(z.array(z.string().max(120)).min(1).max(10))
          .max(10)
          .catch([]),
      }),
    )
    .max(VERIFY_BATCH),
});
export type WebEvidence = z.infer<typeof Research>["items"][number];

export type PoolEvidence = {
  /** CVs that write the full name. */
  fullCvs: number;
  /** CVs that use an abbreviation but never the full name. */
  abbrOnlyCvs: number;
  /** Cosine similarity of the two groups' skill profiles (null: nothing to compare). */
  similarity: number | null;
};
export type ReviewEvidence = { rated: number; goodRate: number; baseRate: number } | null;

export type Verdict = {
  trust: "evidence" | "blocked" | "suggested";
  note: string;
};

/**
 * The rules, kept pure so they are unit-tested:
 *  - not searchable (generic phrase, routine task, metric, job title,
 *    organisation) → blocked; skills and experience terms (programmes,
 *    facilities, vendor platforms, domains a recruiter searches) go on;
 *    A term the organisation's own job descriptions use is never blocked; it
 *    waits for a person instead;
 *  - the full name (preferred / synonym) of a search term → evidence;
 *  - an abbreviation → evidence when the web confirms it stands for the name and
 *    the pool shows no second meaning (too few abbreviation-only CVs to differ,
 *    or their skills look alike, or no other common meaning is known);
 *  - the AI review rating carriers far below others holds any promotion back.
 */
export function decide(
  label: { type: string; text: string },
  web: WebEvidence | null,
  pool: PoolEvidence,
  review: ReviewEvidence,
  /** Job descriptions of this organisation that use the term. */
  jdMentions = 0,
): Verdict {
  if (!web) return { trust: "suggested", note: "Not checked: no web answer." };
  if (web.category === "not_searchable")
    return jdMentions > 0
      ? {
          trust: "suggested",
          note: `Looks generic, but ${jdMentions} of your job descriptions use it. ${web.note}`.trim(),
        }
      : { trust: "blocked", note: `Not a search term. ${web.note}`.trim() };
  if (review && review.rated >= 3 && review.goodRate < review.baseRate / 2)
    return {
      trust: "suggested",
      note: `CVs with it were rated good ${Math.round(review.goodRate * 100)}% of the time, others ${Math.round(review.baseRate * 100)}%.`,
    };
  const what = web.category === "experience" ? "an experience term" : "a skill term";
  if (label.type !== "abbreviation") return { trust: "evidence", note: `Confirmed as ${what}.` };
  if (!web.standard)
    return { trust: "suggested", note: `Not a standard abbreviation for this. ${web.note}`.trim() };
  const alike = pool.similarity !== null && pool.similarity >= SAME_MEANING_SIMILARITY;
  if (pool.abbrOnlyCvs < AMBIGUOUS_MIN_CVS || alike || !web.otherMeanings.length)
    return {
      trust: "evidence",
      note:
        pool.abbrOnlyCvs >= AMBIGUOUS_MIN_CVS && alike
          ? `Confirmed: CVs using ${label.text} alone list the same kind of skills.`
          : `Confirmed as the standard abbreviation.`,
    };
  return {
    trust: "suggested",
    note: `${label.text} also means ${web.otherMeanings.slice(0, 2).join(", ")}; ${pool.abbrOnlyCvs} CVs use it alone with different skills.`,
  };
}

/** Postgres ARE word-bounded pattern for a literal. */
const wordRe = (t: string) => `\\m${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\M`;

/** Cosine similarity of two skill-count vectors. */
export function cosine(a: Map<string, number>, b: Map<string, number>): number | null {
  if (!a.size || !b.size) return null;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, v] of a) {
    na += v * v;
    dot += v * (b.get(k) ?? 0);
  }
  for (const v of b.values()) nb += v * v;
  return dot / Math.sqrt(na * nb);
}

async function poolEvidence(orgId: string, full: string, abbrs: string[]): Promise<PoolEvidence> {
  const fullRe = wordRe(full);
  const rows = rowsOf<{ skills: string[] | null; full: boolean }>(
    await db.execute(sql`
      select skills, coalesce(resume_text, '') ~* ${fullRe} as full
      from candidates
      where org_id = ${orgId}::uuid and merged_into_id is null and resume_text is not null
        and (resume_text ~* ${fullRe}
          or ${abbrs.length ? sql`resume_text ~ ${abbrs.map(wordRe).join("|")}` : sql`false`})
      limit 2000`),
  );
  const vec = (subset: typeof rows) => {
    const m = new Map<string, number>();
    for (const r of subset)
      for (const s of r.skills ?? []) {
        const k = s.trim().toLowerCase();
        if (k) m.set(k, (m.get(k) ?? 0) + 1);
      }
    return m;
  };
  const fullRows = rows.filter((r) => r.full);
  const abbrRows = rows.filter((r) => !r.full);
  return {
    fullCvs: fullRows.length,
    abbrOnlyCvs: abbrRows.length,
    similarity: cosine(vec(fullRows), vec(abbrRows)),
  };
}

async function reviewEvidence(
  orgId: string,
  conceptId: string,
  texts: string[],
): Promise<ReviewEvidence> {
  const re = texts.map(wordRe).join("|");
  const [r] = rowsOf<{ rated: number; good: number; all_rated: number; all_good: number }>(
    await db.execute(sql`
      with req as (
        select distinct requisition_id from requirement_concepts
        where org_id = ${orgId}::uuid and concept_id = ${conceptId}::uuid
      ), s as (
        select s.overall_score, coalesce(c.resume_text, '') ~ ${re} as has
        from profile_match_scores s
        join candidates c on c.id = s.candidate_id and c.org_id = ${orgId}::uuid
        where s.org_id = ${orgId}::uuid and s.review_stage = 'judged'
          and s.requisition_id in (select requisition_id from req)
      )
      select count(*) filter (where has)::int as rated,
        count(*) filter (where has and overall_score >= 60)::int as good,
        count(*)::int as all_rated,
        count(*) filter (where overall_score >= 60)::int as all_good
      from s`),
  );
  if (!r || !r.rated) return null;
  return {
    rated: r.rated,
    goodRate: r.good / r.rated,
    baseRate: r.all_rated ? r.all_good / r.all_rated : 0,
  };
}

async function jdMentions(orgId: string, label: string, abbrs: string[]): Promise<number> {
  const parts = [`(${wordRe(label)})`, ...abbrs.map((a) => `(${wordRe(a)})`)];
  // The full name is matched in any case, abbreviations only as written.
  const [r] = rowsOf<{ n: number }>(
    await db.execute(sql`
      select count(*)::int as n from requisitions r,
        lateral (select concat_ws(E'\n', r.title, r.responsibilities,
          array_to_string(r.must_have_skills, E'\n'), array_to_string(r.good_to_have_skills, E'\n')) as t) x
      where r.org_id = ${orgId}::uuid
        and (x.t ~* ${parts[0]!}
          or ${abbrs.length ? sql`x.t ~ ${parts.slice(1).join("|")}` : sql`false`})`),
  );
  return r?.n ?? 0;
}

type Unit = {
  conceptId: string;
  label: string;
  labels: { id: string; text: string; type: string }[];
};

/** Concepts with unchecked low-confidence labels. */
async function unchecked(orgId: string, limit: number, skip: string[] = []): Promise<Unit[]> {
  const rows = rowsOf<{
    concept_id: string;
    concept: string;
    id: string;
    text: string;
    type: string;
  }>(
    await db.execute(sql`
      with c as (
        select distinct l.concept_id from thesaurus_labels l
        join thesaurus_concepts k on k.id = l.concept_id
        where l.org_id = ${orgId}::uuid and l.trust in ('suggested', 'evidence') and l.type <> 'hidden'
          and l.source <> 'person' and l.decided_by is null and l.checked_at is null
          and k.kind not in ('language', 'organisation')
          ${skip.length ? sql`and l.concept_id::text <> all(${`{${skip.join(",")}}`}::text[])` : sql``}
        order by l.concept_id limit ${limit}
      )
      select l.concept_id, k.label as concept, l.id, l.text, l.type
      from thesaurus_labels l join thesaurus_concepts k on k.id = l.concept_id
      where l.concept_id in (select concept_id from c) and l.org_id = ${orgId}::uuid
        and l.trust in ('suggested', 'evidence') and l.type <> 'hidden' and l.source <> 'person'
        and l.decided_by is null and l.checked_at is null`),
  );
  const by = new Map<string, Unit>();
  for (const r of rows) {
    const u = by.get(r.concept_id) ?? { conceptId: r.concept_id, label: r.concept, labels: [] };
    u.labels.push({ id: r.id, text: r.text, type: r.type });
    by.set(r.concept_id, u);
  }
  return [...by.values()];
}

/**
 * Check low-confidence labels, VERIFY_BATCH concepts per web call. Returns how
 * many labels were promoted, blocked or left for a person.
 */
export async function verifyLabels(orgId: string, opts: { batches?: number } = {}) {
  const { aiResearchJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
  const out = { checked: 0, promoted: 0, blocked: 0, left: 0, split: 0 };
  const skip: string[] = [];
  let failures = 0;
  for (let b = 0; b < (opts.batches ?? Infinity); b++) {
    const units = await unchecked(orgId, VERIFY_BATCH, skip);
    if (!units.length) break;
    const lines = units.map((u, i) => {
      const abbrs = u.labels.filter((l) => l.type === "abbreviation").map((l) => l.text);
      const others = [
        ...new Set(
          u.labels
            .filter(
              (l) => l.type !== "abbreviation" && l.text.toLowerCase() !== u.label.toLowerCase(),
            )
            .map((l) => l.text),
        ),
      ].slice(0, 8);
      return `${i}. ${u.label}${abbrs.length ? ` (${abbrs.join(", ")})` : ""}${
        others.length ? ` — also written: ${others.join("; ")}` : ""
      }`;
    });
    const res = await aiResearchJson<unknown>({
      orgId,
      feature: "thesaurus_verify",
      system: [
        INJECTION_RULES,
        "You check entries for a recruiting skills thesaurus against current industry usage.",
        "For each numbered entry (a name, with abbreviations in brackets) answer:",
        "- standard: the abbreviation commonly stands for this name in some industry (true when there is no abbreviation);",
        "- category: 'skill' for a skill, tool, technology, method, qualification, certification or standard; 'experience' for a programme, project, facility type, vendor platform or technical domain a recruiter could search CVs for (Shared Rural Network, Huawei ISDP, load despatch centre); 'not_searchable' for a generic phrase, routine task or document, metric, job title, organisation or place;",
        "- otherMeanings: other common work meanings of the abbreviation, if any;",
        '- notSame: the \'also written\' names that are NOT the same thing as the entry — narrower, broader, a product or variant of it, or merely related (Oracle SQL is not SQL; GitLab CI is not CI/CD) — in groups, each group holding names that mean the same as each other ([["On-Premises","On-Prem"]]); empty when all mean the same;',
        "- note: one plain sentence.",
        'Return ONLY JSON: {"items":[{"i","standard","category","otherMeanings":[],"notSame":[[]],"note"}]}.',
      ].join("\n"),
      prompt: untrusted("thesaurus_entries", lines.join("\n")),
    });
    const parsed = res.ok ? Research.safeParse(res.data) : null;
    if (!parsed?.success) {
      log.warn("thesaurus.verify_failed", { org_id: orgId });
      // Skip this batch for the rest of the run; stop after repeated failures.
      skip.push(...units.map((u) => u.conceptId));
      if (++failures >= 3) break;
      continue;
    }
    const web = new Map(parsed.data.items.map((it) => [it.i, it]));
    for (const [i, u] of units.entries()) {
      const abbrs = u.labels.filter((l) => l.type === "abbreviation").map((l) => l.text);
      const pool = await poolEvidence(orgId, u.label, abbrs);
      const review = await reviewEvidence(orgId, u.conceptId, [u.label, ...abbrs]);
      const w = web.get(i) ?? null;
      // No answer: leave the labels as they are, to be checked on a later run.
      if (!w) continue;
      // Each name that is not the same thing → the first name of its group.
      const notSame = new Map<string, string>();
      for (const g of w.notSame)
        for (const t of g) notSame.set(t.trim().toLowerCase(), g[0]!.trim());
      const jds = await jdMentions(orgId, u.label, abbrs);
      for (const l of u.labels) {
        if (l.type !== "abbreviation" && notSame.has(l.text.trim().toLowerCase())) {
          // Not the same thing: it becomes a concept of its own.
          await splitLabel(orgId, l.id, l.text, notSame.get(l.text.trim().toLowerCase())!, u.label);
          out.split++;
          continue;
        }
        const v = decide(l, w, pool, review, jds);
        const note = res.ok && !res.grounded ? `${v.note} (No live web check.)` : v.note;
        await db
          .update(thesaurusLabels)
          .set({
            trust: v.trust,
            checkedAt: new Date(),
            checkNote: note,
            checkSignals: {
              ...(w
                ? {
                    web: {
                      standard: w.standard,
                      category: w.category,
                      otherMeanings: w.otherMeanings,
                    },
                  }
                : {}),
              pool,
              jdMentions: jds,
              review,
            },
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(thesaurusLabels.orgId, orgId),
              eq(thesaurusLabels.id, l.id),
              inArray(thesaurusLabels.trust, ["suggested", "evidence"]),
            ),
          );
        out.checked++;
        if (v.trust === "evidence") out.promoted++;
        else if (v.trust === "blocked") out.blocked++;
        else out.left++;
      }
    }
  }
  await dedupeLabels(orgId);
  return out;
}

/** Move a label that is not the same thing onto a concept of its own. */
async function splitLabel(
  orgId: string,
  labelId: string,
  text: string,
  group: string,
  from: string,
) {
  const { upsertConcept } = await import("./thesaurus.server");
  const conceptId = await upsertConcept(orgId, group);
  const note = `Moved to its own concept: not the same as ${from}.`;
  try {
    await db
      .update(thesaurusLabels)
      .set({
        conceptId,
        type: text === group ? "preferred" : "synonym",
        checkedAt: new Date(),
        checkNote: note,
        updatedAt: new Date(),
      })
      .where(and(eq(thesaurusLabels.orgId, orgId), eq(thesaurusLabels.id, labelId)));
  } catch {
    // The new concept already has this label.
    await db
      .delete(thesaurusLabels)
      .where(and(eq(thesaurusLabels.orgId, orgId), eq(thesaurusLabels.id, labelId)));
  }
}

/**
 * Remove labels that add nothing (no AI): a translation spelled like the
 * concept's English label, an abbreviation repeated under other languages (it
 * is the same in every language), and a case-insensitive copy spelled exactly
 * like an abbreviation. A copy in another case stays: CVs write "K8s" where
 * the abbreviation is "K8S", and the abbreviation only matches as written. A person's labels stay.
 */
export async function dedupeLabels(orgId: string) {
  // Mixed-case names stored as abbreviations (MySQL, GitHub) match in any case.
  await db.execute(sql`
    delete from thesaurus_labels t
    where t.org_id = ${orgId}::uuid and t.case_sensitive and regexp_replace(t.text, 's$', '') ~ '[a-z]'
      and exists (select 1 from thesaurus_labels e where e.org_id = t.org_id and e.concept_id = t.concept_id
        and e.lang = t.lang and not e.case_sensitive and e.text_norm = t.text_norm)`);
  await db.execute(sql`
    update thesaurus_labels set case_sensitive = false,
      type = case when type = 'abbreviation' then 'synonym' else type end, updated_at = now()
    where org_id = ${orgId}::uuid and case_sensitive and regexp_replace(text, 's$', '') ~ '[a-z]'`);
  await db.execute(sql`
    delete from thesaurus_labels t
    where t.org_id = ${orgId}::uuid and t.source <> 'person' and t.decided_by is null and (
      (t.lang <> 'en' and exists (
        select 1 from thesaurus_labels e where e.org_id = t.org_id and e.concept_id = t.concept_id
          and e.lang = 'en' and e.text_norm = t.text_norm and e.case_sensitive = t.case_sensitive))
      or (not t.case_sensitive and exists (
        select 1 from thesaurus_labels a where a.org_id = t.org_id and a.concept_id = t.concept_id
          and a.case_sensitive and a.text = t.text and a.trust <> 'blocked'))
    )`);
}

/** Clear checks so labels are checked again (after the rules change). */
export async function resetChecks(orgId: string, labelIds?: string[]) {
  await db
    .update(thesaurusLabels)
    .set({ checkedAt: null, checkNote: null, checkSignals: null })
    .where(
      and(
        eq(thesaurusLabels.orgId, orgId),
        labelIds ? inArray(thesaurusLabels.id, labelIds) : sql`true`,
      ),
    );
}
