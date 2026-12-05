/**
 * Organisation glossary (docs/org-glossary-plan.md, phases 1–2): concepts and
 * the ways they are written. One resolver feeds every search path; it never
 * blocks a search — any failure falls back to the terms the caller already has.
 *
 * Used now:
 *  - ai_expansion forms (the per-role expansion and its translations) as soon as
 *    they are suggested, exactly as the expansion was used before;
 *  - person and approved forms;
 *  - learned_miss forms only once a person approves them.
 * A blocked form is never used, whatever its source.
 */
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import {
  glossaryConcepts,
  glossaryForms,
  type GlossaryForm,
  type GlossarySource,
} from "@db/schema";
import { db } from "../db";
import { log } from "../log";

export { normTerm } from "@/lib/term-norm";
import { normTerm } from "@/lib/term-norm";

/** A form the resolver may use for matching. */
export function usable(f: { status: string; source: string }): boolean {
  if (f.status === "blocked") return false;
  if (f.status === "approved") return true;
  return f.source === "ai_expansion" || f.source === "person" || f.source === "platform";
}

const MAX_TERM = 80;
/** Most translated terms used per requirement and language. */
const MAX_PER_LANG = 8;

/** A form a person (or the platform) stands behind, not only an AI suggestion. */
export function vouched(f: { status: string; source: string }): boolean {
  return f.status === "approved" || f.source === "person" || f.source === "platform";
}

export type Resolved = {
  /** English terms, searched in every CV. */
  terms: string[];
  /** Terms per other language, searched only in CVs written in that language. */
  byLang: Record<string, string[]>;
  blocked: Set<string>;
};

/** A Postgres text[] literal (`{"a","b"}`), safe for any string. */
const pgTextArray = (xs: string[]) =>
  `{${xs.map((x) => `"${x.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;

/** Get or create the organisation's concept for a requirement label. */
async function conceptIds(orgId: string, labels: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(labels.map((l) => l.trim()).filter(Boolean))];
  if (!uniq.length) return new Map();
  await db
    .insert(glossaryConcepts)
    .values(uniq.map((label) => ({ orgId, label })))
    .onConflictDoNothing();
  const rows = await db
    .select({ id: glossaryConcepts.id, label: glossaryConcepts.label })
    .from(glossaryConcepts)
    .where(
      and(
        eq(glossaryConcepts.orgId, orgId),
        inArray(
          sql`lower(${glossaryConcepts.label})`,
          uniq.map((l) => l.toLowerCase()),
        ),
      ),
    );
  const byLower = new Map(rows.map((r) => [r.label.toLowerCase(), r.id]));
  return new Map(uniq.map((l) => [l, byLower.get(l.toLowerCase())!]));
}

export type NewForm = {
  label: string;
  term: string;
  lang?: string;
  form?: GlossaryForm;
  source: GlossarySource;
  contexts?: string[];
};

/** Record forms (idempotent); a form seen again gains evidence, its status is kept. */
export async function recordForms(
  orgId: string,
  forms: NewForm[],
  opts: { bump?: boolean } = {},
): Promise<number> {
  const bump = opts.bump ?? true;
  const clean = forms
    .map((f) => ({ ...f, display: f.term.trim(), norm: normTerm(f.term) }))
    .filter((f) => f.norm.length >= 2 && f.norm.length <= MAX_TERM);
  if (!clean.length) return 0;
  const ids = await conceptIds(
    orgId,
    clean.map((f) => f.label),
  );
  const values = clean.map((f) => ({
    conceptId: ids.get(f.label.trim())!,
    orgId,
    term: f.norm,
    termDisplay: f.display,
    lang: f.lang ?? "en",
    form: f.form ?? ("synonym" as const),
    contexts: f.contexts ?? [],
    source: f.source,
  }));
  // One row per key in a batch, or the upsert would touch a row twice.
  const seen = new Set<string>();
  const unique = values.filter((v) => {
    const k = `${v.conceptId}|${v.lang}|${v.term}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  for (let i = 0; i < unique.length; i += 500) {
    const rows = unique
      .slice(i, i + 500)
      .map(
        (v) =>
          sql`(${v.conceptId}::uuid, ${v.orgId}::uuid, ${v.term}, ${v.termDisplay}, ${v.lang}, ${v.form}, ${pgTextArray(v.contexts)}::text[], ${v.source})`,
      );
    await db.execute(sql`
      insert into glossary_forms (concept_id, org_id, term, term_display, lang, form, contexts, source)
      values ${sql.join(rows, sql`, `)}
      on conflict (
        coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid),
        coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid),
        concept_id, lang, term)
      do update set evidence = glossary_forms.evidence + ${bump ? 1 : 0},
        updated_at = case when ${bump} then now() else glossary_forms.updated_at end
    `);
  }
  return unique.length;
}

/**
 * The resolver: for each requirement label, the glossary terms to search with
 * (usable, normalised) and the terms blocked for it. Organisation-wide forms
 * plus platform forms (org_id null) for a concept of the same label.
 */
export async function resolveTerms(
  orgId: string,
  labels: string[],
): Promise<Map<string, Resolved>> {
  const out = new Map<string, Resolved>();
  const lower = [...new Set(labels.map((l) => l.trim().toLowerCase()).filter(Boolean))];
  if (!lower.length) return out;
  const rows = await db
    .select({
      label: glossaryConcepts.label,
      term: glossaryForms.term,
      status: glossaryForms.status,
      source: glossaryForms.source,
      lang: glossaryForms.lang,
    })
    .from(glossaryForms)
    .innerJoin(glossaryConcepts, eq(glossaryConcepts.id, glossaryForms.conceptId))
    .where(
      and(
        or(eq(glossaryForms.orgId, orgId), isNull(glossaryForms.orgId)),
        or(eq(glossaryConcepts.orgId, orgId), isNull(glossaryConcepts.orgId)),
        isNull(glossaryForms.clientId),
        inArray(sql`lower(${glossaryConcepts.label})`, lower),
      ),
    );
  for (const l of labels) {
    const mine = rows.filter((r) => r.label.toLowerCase() === l.trim().toLowerCase());
    const blocked = new Set(mine.filter((r) => r.status === "blocked").map((r) => r.term));
    const ok = mine.filter((r) => usable(r) && !blocked.has(r.term));
    const byLang: Record<string, string[]> = {};
    for (const r of ok) {
      if (r.lang === "en") continue;
      const xs = (byLang[r.lang] ??= []);
      if (!xs.includes(r.term) && xs.length < MAX_PER_LANG) xs.push(r.term);
    }
    out.set(l, {
      // English: only forms a person stands behind (approved, added, platform).
      // Other roles' AI expansions stay out — they doubled the terms and let
      // weak CVs in ahead of good ones.
      terms: [...new Set(ok.filter((r) => r.lang === "en" && vouched(r)).map((r) => r.term))],
      byLang,
      blocked,
    });
  }
  return out;
}

/** Languages other than English that at least `min` of the organisation's CVs are written in. */
export async function poolLanguages(orgId: string, min = 3): Promise<string[]> {
  const rows = (await db.execute(sql`
    select cv_language as lang, count(*)::int as n from candidates
    where org_id = ${orgId} and cv_language is not null and cv_language <> 'en'
      and merged_into_id is null
    group by cv_language having count(*) >= ${min} order by n desc limit 8
  `)) as unknown as { rows?: { lang: string }[] } | { lang: string }[];
  const list = Array.isArray(rows) ? rows : (rows.rows ?? []);
  return list.map((r) => r.lang);
}

const Translations = z.object({
  groups: z
    .array(
      z.object({
        requirement: z.string(),
        lang: z.string(),
        terms: z.array(z.string()).max(8),
      }),
    )
    .max(200),
});

/**
 * Make sure every requirement has forms in each pool language — once per
 * concept and language, kept for every later role. Returns how many were added.
 */
export async function ensureTranslations(
  orgId: string,
  roleTitle: string,
  labels: string[],
  langs: string[],
): Promise<number> {
  if (!labels.length || !langs.length) return 0;
  const have = (await db
    .select({ label: glossaryConcepts.label, lang: glossaryForms.lang })
    .from(glossaryForms)
    .innerJoin(glossaryConcepts, eq(glossaryConcepts.id, glossaryForms.conceptId))
    .where(
      and(
        eq(glossaryForms.orgId, orgId),
        inArray(glossaryForms.lang, langs),
        inArray(
          sql`lower(${glossaryConcepts.label})`,
          labels.map((l) => l.toLowerCase()),
        ),
      ),
    )) as { label: string; lang: string }[];
  const done = new Set(have.map((h) => `${h.label.toLowerCase()}|${h.lang}`));
  const missing = labels.filter((l) => langs.some((g) => !done.has(`${l.toLowerCase()}|${g}`)));
  if (!missing.length) return 0;
  const { aiJson } = await import("@/lib/ai-gateway.server");
  const res = await aiJson({
    orgId,
    feature: "glossary_expand",
    schema: Translations,
    system:
      "You give the ways a recruiting requirement is written in CVs in other languages. For each " +
      "requirement and each language code, give up to 6 short terms a CV in that language would use: " +
      "the translation, the local abbreviation, and local job titles that evidence it. Keep " +
      "internationally used technical abbreviations and product names as they are only if CVs in that " +
      "language use them too. No generic words. Return ONLY JSON: " +
      '{"groups":[{"requirement","lang","terms":[...]}]}.',
    prompt: JSON.stringify({ role: roleTitle, languages: langs, requirements: missing }),
  });
  if (!res.ok) {
    log.warn("glossary.translate_failed", { org_id: orgId });
    return 0;
  }
  const byLower = new Map(missing.map((m) => [m.toLowerCase(), m]));
  return recordForms(
    orgId,
    res.data.groups.flatMap((g) => {
      const label = byLower.get(g.requirement.toLowerCase());
      if (!label || !langs.includes(g.lang)) return [];
      return g.terms.map((term) => ({
        label,
        term,
        lang: g.lang,
        form: "translation" as const,
        source: "ai_expansion" as const,
      }));
    }),
  );
}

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
  if (TITLE.test(p)) return false;
  if (COMPANY.test(p)) return false;
  return true;
}

const Mined = z.object({
  items: z
    .array(z.object({ requirement: z.string(), phrases: z.array(z.string()).max(4) }))
    .max(60),
});

/**
 * Learn from a miss: the AI rated this CV strong, but the keyword pass ranked it
 * low, so the words the CV uses for its met requirements are missing forms.
 * They are kept as suggestions (learned_miss) until a person approves them.
 */
export async function learnFromMiss(
  orgId: string,
  cvLanguage: string | null,
  met: { requirement: string; passages: string[] }[],
  knownTerms: Map<string, string[]>,
): Promise<number> {
  const items = met
    .map((m) => ({ requirement: m.requirement, passages: m.passages.slice(0, 3) }))
    .filter((m) => m.passages.length);
  if (!items.length) return 0;
  const { aiJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
  const res = await aiJson({
    orgId,
    feature: "glossary_mine",
    schema: Mined,
    system:
      INJECTION_RULES +
      "\nFor each requirement, quote the short phrases (1–4 words, exactly as written, in the CV's own " +
      "language) that name the skill, technology, method, standard or certification the CV passages use " +
      "to show it — abbreviations and local terms especially. Never a company, employer, client, product " +
      "brand, place, person, job title, duration, date or number: those describe one person, not the " +
      "requirement. Leave out phrases already in the known terms. Return ONLY JSON: " +
      '{"items":[{"requirement","phrases":[...]}]}.',
    prompt:
      JSON.stringify({
        requirements: items.map((i) => ({
          requirement: i.requirement,
          known: (knownTerms.get(i.requirement) ?? []).slice(0, 20),
        })),
      }) +
      "\n" +
      untrusted(
        "cv_passages",
        items.map((i) => `# ${i.requirement}\n${i.passages.join("\n")}`).join("\n\n"),
      ),
  });
  if (!res.ok) return 0;
  const known = (r: string) => new Set((knownTerms.get(r) ?? []).map(normTerm));
  const byLower = new Map(items.map((i) => [i.requirement.toLowerCase(), i.requirement]));
  return recordForms(
    orgId,
    res.data.items.flatMap((it) => {
      const label = byLower.get(it.requirement.toLowerCase());
      if (!label) return [];
      const passages = normTerm(items.find((i) => i.requirement === label)!.passages.join(" "));
      return (
        it.phrases
          // Only phrases really in the CV, and not already searched for.
          .filter(
            (p) =>
              isSearchTerm(p) && passages.includes(normTerm(p)) && !known(label).has(normTerm(p)),
          )
          .map((term) => ({
            label,
            term,
            lang: cvLanguage ?? "en",
            source: "learned_miss" as const,
          }))
      );
    }),
  );
}
