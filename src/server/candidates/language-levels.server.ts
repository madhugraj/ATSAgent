/**
 * Spoken-language levels, read by AI (docs/org-glossary-plan.md §13). No text
 * patterns: the model reads a CV's own words in any language and answers with
 * a CEFR code; code only compares the codes.
 *
 *   CVs  the lines of the latest accepted CV that name a language (found by the
 *        thesaurus's language labels, not patterns) go to the model ten CVs per
 *        call; each language it reports is placed on its concept through the
 *        thesaurus and stored as a `lang_level` fact (value 1 = A1 … 6 = C2).
 *        A `_read` marker per CV version means "read", so a CV that states no
 *        level is not sent again.
 *   JDs  the JD parser returns CEFR codes (src/lib/jd-import.server.ts); levels
 *        stored before that are mapped once by the model, distinct strings only.
 *
 * Bounded per tick; never throws into the caller. Rows are erased with the candidate.
 */
import { sql } from "drizzle-orm";
import { z } from "zod";

import { CEFR, cefrRank } from "@/lib/jd-requirements";
import { db } from "../db";
import { log } from "../log";
import { resolveText, rowsOf } from "../thesaurus/thesaurus.server";
import { labelMatcher } from "./concept-index.server";

const CVS_PER_CALL = 10;
const EXCERPT_CHARS = 900;
const READ_KEY = "_read";

const CvLevels = z.object({
  items: z.array(
    z.object({
      cv: z.number().int(),
      languages: z
        .array(
          z.object({
            language: z.string().trim().min(2).max(40),
            cefr: z.enum(CEFR).nullable().catch(null),
          }),
        )
        .max(12)
        .catch([]),
    }),
  ),
});

const JdLevels = z.object({
  items: z.array(z.object({ i: z.number().int(), cefr: z.enum(CEFR).nullable().catch(null) })),
});

const SYSTEM_CV =
  "You read the spoken-language part of CV excerpts. For each numbered excerpt, list every spoken " +
  "language the candidate states, by its English name (German, not Deutsch), with the CEFR level " +
  "the candidate's own words give it, whatever language they are written in: native, mother tongue " +
  "or bilingual is C2; fluent or full professional is C1; business or professional working " +
  "proficiency is B2; conversational or intermediate is B1; basic or elementary is A2; beginner is " +
  "A1; an explicit CEFR code wins. cefr is null when no level is stated. Never list programming " +
  "languages. Never guess a level from anything else in the CV. Return ONLY JSON: " +
  '{"items":[{"cv":number,"languages":[{"language":string,"cefr":"A1"|"A2"|"B1"|"B2"|"C1"|"C2"|null}]}]}.';

/** CV versions not read yet: latest accepted version with no `_read` marker for it. */
async function unread(orgId: string, limit: number) {
  return rowsOf<{ id: string; version_id: string; text: string }>(
    await db.execute(sql`
      select c.id, v.id as version_id, left(coalesce(c.resume_text, ''), 30000) as text
      from candidates c
      join lateral (
        select v.id from candidate_cv_versions v
        where v.org_id = c.org_id and v.candidate_id = c.id and v.accepted
        order by v.created_at desc limit 1) v on true
      where c.org_id = ${orgId}::uuid and c.merged_into_id is null
        and not exists (
          select 1 from candidate_facts f
          where f.candidate_id = c.id and f.kind = 'lang_level' and f.key = ${READ_KEY}
            and f.version_id = v.id)
      order by c.created_at desc
      limit ${limit}`),
  );
}

/** Lines of a CV that name a spoken language (thesaurus labels), with their neighbours. */
export function languageExcerpt(text: string, names: (line: string) => Set<string>): string {
  const lines = text.split("\n");
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (names(l).size)
      for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < lines.length) keep.add(j);
  });
  return [...keep]
    .sort((a, b) => a - b)
    .map((i) => lines[i]!.trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, EXCERPT_CHARS);
}

/** Read language levels for up to `limit` unread CVs of one organisation. */
export async function readCvLanguageLevels(orgId: string, limit = 40) {
  const cvs = await unread(orgId, limit);
  if (!cvs.length) return { read: 0, levels: 0 };
  const labels = rowsOf<{ concept_id: string; text: string; case_sensitive: boolean }>(
    await db.execute(sql`
      select distinct l.concept_id, l.text, l.case_sensitive from thesaurus_labels l
      join thesaurus_concepts c on c.id = l.concept_id and c.kind = 'language'
        and (c.org_id = ${orgId}::uuid or c.org_id is null)
      where (l.org_id = ${orgId}::uuid or l.org_id is null)
        and l.type <> 'hidden' and l.trust <> 'blocked'`),
  );
  const names = labelMatcher(labels);
  const excerpts = cvs.map((c) => ({ ...c, excerpt: languageExcerpt(c.text, names) }));
  const found = new Map<string, { language: string; cefr: (typeof CEFR)[number] | null }[]>();
  const toRead = excerpts.filter((e) => e.excerpt);
  const { aiJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
  for (let i = 0; i < toRead.length; i += CVS_PER_CALL) {
    const part = toRead.slice(i, i + CVS_PER_CALL);
    const res = await aiJson({
      orgId,
      feature: "language_levels",
      schema: CvLevels,
      system: INJECTION_RULES + "\n" + SYSTEM_CV,
      prompt: untrusted(
        "cv_language_excerpts",
        part.map((p, n) => `### CV ${n}\n${p.excerpt}`).join("\n\n"),
      ),
    });
    if (!res.ok) {
      log.warn("language_levels.cv_failed", { org_id: orgId });
      // Unread CVs stay unread; the next tick tries again.
      for (const p of part) excerpts.splice(excerpts.indexOf(p), 1);
      continue;
    }
    for (const it of res.data.items) {
      const p = part[it.cv];
      if (p) found.set(p.id, it.languages);
    }
  }

  // Each language the model names, placed on its concept through the thesaurus.
  const conceptOf = new Map<string, string | null>();
  for (const name of new Set([...found.values()].flat().map((l) => l.language))) {
    const r = await resolveText(orgId, name).catch(() => null);
    conceptOf.set(name, r?.concepts[0] ?? null);
  }
  const rows: ReturnType<typeof sql>[] = [];
  for (const e of excerpts) {
    rows.push(
      sql`(${orgId}::uuid, ${e.id}::uuid, ${e.version_id}::uuid, 'lang_level', ${READ_KEY}, 0, null)`,
    );
    const best = new Map<string, number>();
    for (const l of found.get(e.id) ?? []) {
      const id = conceptOf.get(l.language);
      const rank = cefrRank(l.cefr);
      if (id && rank) best.set(id, Math.max(best.get(id) ?? 0, rank));
    }
    for (const [id, rank] of best)
      rows.push(
        sql`(${orgId}::uuid, ${e.id}::uuid, ${e.version_id}::uuid, 'lang_level', ${id}, ${rank}, ${e.excerpt.slice(0, 160)})`,
      );
  }
  if (!excerpts.length) return { read: 0, levels: 0 };
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      delete from candidate_facts where org_id = ${orgId}::uuid and kind = 'lang_level'
        and candidate_id = any(${`{${excerpts.map((e) => e.id).join(",")}}`}::uuid[])`);
    await tx.execute(sql`
      insert into candidate_facts (org_id, candidate_id, version_id, kind, key, value, evidence)
      values ${sql.join(rows, sql`, `)}
      on conflict do nothing`);
  });
  return { read: excerpts.length, levels: rows.length - excerpts.length };
}

/**
 * JD levels stored before the parser returned CEFR codes: the distinct level
 * words of an organisation's latest profiles, mapped once by the model and
 * written back as codes.
 */
export async function normaliseJdLevels(orgId: string) {
  const rows = rowsOf<{
    id: string;
    profile: { languages?: { name: string; level: string | null }[] };
  }>(
    await db.execute(sql`
      select distinct on (requisition_id) id, profile from jd_requirement_profiles
      where org_id = ${orgId}::uuid order by requisition_id, created_at desc`),
  );
  const words = [
    ...new Set(
      rows.flatMap((r) =>
        (r.profile.languages ?? [])
          .map((l) => l.level?.trim())
          .filter((w): w is string => !!w && !cefrRank(w)),
      ),
    ),
  ];
  if (!words.length) return { mapped: 0 };
  const { aiJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
  const res = await aiJson({
    orgId,
    feature: "language_levels",
    schema: JdLevels,
    system:
      INJECTION_RULES +
      "\nEach numbered line is the spoken-language level a job description asks for, in any " +
      "language. Give its CEFR code: native or mother tongue is C2, fluent C1, business B2, " +
      "intermediate or conversational B1, basic A2, beginner A1; null when it states no level. " +
      'Return ONLY JSON: {"items":[{"i":number,"cefr":"A1"|"A2"|"B1"|"B2"|"C1"|"C2"|null}]}.',
    prompt: untrusted("jd_language_levels", words.map((w, i) => `${i}. ${w}`).join("\n")),
  });
  if (!res.ok) {
    log.warn("language_levels.jd_failed", { org_id: orgId });
    return { mapped: 0 };
  }
  // A word the model leaves out is treated as no level, so it is not sent again every tick.
  const code = new Map<string, string | null>(words.map((w) => [w, null]));
  for (const it of res.data.items) if (words[it.i] !== undefined) code.set(words[it.i]!, it.cefr);
  let mapped = 0;
  for (const r of rows) {
    const langs = r.profile.languages ?? [];
    if (!langs.some((l) => l.level && code.has(l.level.trim()))) continue;
    const next = langs.map((l) =>
      l.level && code.has(l.level.trim()) ? { ...l, level: code.get(l.level.trim()) ?? null } : l,
    );
    await db.execute(sql`
      update jd_requirement_profiles
      set profile = jsonb_set(profile, '{languages}', ${JSON.stringify(next)}::jsonb)
      where id = ${r.id}::uuid and org_id = ${orgId}::uuid`);
    mapped++;
  }
  return { mapped };
}

/** The background step (cv-processing cron): JD levels, then unread CVs, per organisation. */
export async function drainLanguageLevels(opts: { orgId?: string; limit?: number } = {}) {
  try {
    const orgs = opts.orgId
      ? [opts.orgId]
      : rowsOf<{ org_id: string }>(
          await db.execute(sql`select distinct org_id from candidate_cv_versions where accepted`),
        ).map((r) => r.org_id);
    let read = 0;
    let levels = 0;
    for (const orgId of orgs) {
      await normaliseJdLevels(orgId);
      const r = await readCvLanguageLevels(orgId, opts.limit ?? 40);
      read += r.read;
      levels += r.levels;
    }
    return { read, levels };
  } catch (e) {
    log.warn("language_levels.drain_failed", { error: e as Error });
    return { read: 0, levels: 0, error: 1 };
  }
}
