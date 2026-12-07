/**
 * Facts computed from a candidate's latest accepted CV — no AI
 * (docs/search-meaning-study.md §10). Requirements that are facts rather than
 * skills ("10+ years in Telecom/IT", "BSc", "3-shift 24/7", "Fluent German")
 * are checked by rule against these instead of by keyword.
 *
 *   years  per concept: months in dated roles whose text shows that field, or a
 *          close one (concept vectors ≥ DOMAIN_BAR: a RAN Engineer role counts
 *          for Telecommunications); 'total' for all roles
 *   degree highest level named in education (1 bachelor, 2 master, 3 doctorate)
 *   shift  the CV shows shift, 24/7 or on-call work
 *   spoken languages are language concepts in the concept index already;
 *          lang_level per language concept: the CEFR level (1–6) the CV states
 *          next to it (src/lib/language-level.ts), when it states one
 *
 * Rebuilt with the concept index (rebuildIndex); rows are erased with the candidate.
 */
import { sql } from "drizzle-orm";

import { readLevel, requiredLevel } from "@/lib/language-level";
import { db } from "../db";
import { rowsOf } from "../thesaurus/thesaurus.server";
import { labelMatcher } from "./concept-index.server";

/** A field counts for a requirement's field at this concept-vector similarity. */
export const DOMAIN_BAR = 0.75;

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
  januar: 1,
  februar: 2,
  marz: 3,
  mai: 5,
  juni: 6,
  juli: 7,
  okt: 10,
  dez: 12,
  ene: 1,
  abr: 4,
  ago: 8,
  dic: 12,
  janv: 1,
  fevr: 2,
  avr: 4,
  juil: 7,
  aout: 8,
};
const NOW_WORDS =
  /\b(present|today|now|current|currently|ongoing|heute|aktuell|bis heute|actual|actualidad|presente|aujourd'hui)\b/i;

/** A CV date ("Mar 2023", "10/2022", "2021", "2019-05", "present") as a month count, or null. */
export function parseMonth(text: string | null | undefined, now = new Date()): number | null {
  if (!text) return null;
  const t = text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .trim();
  if (NOW_WORDS.test(t)) return now.getFullYear() * 12 + now.getMonth() + 1;
  const year = /\b(19[5-9]\d|20\d\d)\b/.exec(t);
  if (!year) return null;
  const y = Number(year[1]);
  let m = 0;
  const num = /\b(\d{1,2})\s*[/.-]\s*(?:19|20)\d\d\b|\b(?:19|20)\d\d\s*[/.-]\s*(\d{1,2})\b/.exec(t);
  if (num) m = Number(num[1] ?? num[2]);
  if (!(m >= 1 && m <= 12)) {
    const word = /\b([a-z]{3,8})\.?\s/.exec(`${t} `);
    m = word ? (MONTHS[word[1]!] ?? MONTHS[word[1]!.slice(0, 3)] ?? 0) : 0;
  }
  return y * 12 + (m >= 1 && m <= 12 ? m : 6);
}

/** Total months covered by intervals, overlaps counted once. */
export function mergedMonths(spans: [number, number][]): number {
  const s = spans.filter(([a, b]) => b >= a).sort((x, y) => x[0] - y[0]);
  let total = 0;
  let cur: [number, number] | null = null;
  for (const [a, b] of s) {
    if (!cur || a > cur[1]) {
      if (cur) total += cur[1] - cur[0] + 1;
      cur = [a, b];
    } else cur[1] = Math.max(cur[1], b);
  }
  if (cur) total += cur[1] - cur[0] + 1;
  return total;
}

/** Highest degree level an education text names (0 when none). */
export function degreeLevel(text: string | null | undefined): number {
  const t = (text ?? "").normalize("NFD").replace(/\p{M}+/gu, "");
  if (/\b(ph\.?\s?d|doctor(ate)?|dr\.\s?(rer|ing|phil)|promotion|doctorado|doctorat)\b/i.test(t))
    return 3;
  if (
    /\b(master|m\.?\s?sc|m\.?\s?s\b|m\.?\s?a\b|mba|m\.?\s?eng|m\.?\s?tech|diplom|dipl\.|magister|maestr[ií]a|ms\b)/i.test(
      t,
    )
  )
    return 2;
  if (
    /\b(bachelor|b\.?\s?sc|b\.?\s?s\b|b\.?\s?a\b|b\.?\s?eng|b\.?\s?tech|b\.?\s?e\b|licenciatura|licence|undergraduate degree|honours|hons)/i.test(
      t,
    )
  )
    return 1;
  return 0;
}

const SHIFT =
  /\b(24\s*[/x]\s*7|shift(s|work| work)?|on[- ]?call|night (work|duty)|rotating roster|schicht\w*|bereitschaft\w*|turnos?)\b/i;

/** What a requirement asks as a fact, read from its text (null when it is a skill). */
export type FactRule =
  | { kind: "years"; min: number }
  | { kind: "degree"; level: number }
  | { kind: "shift" }
  | { kind: "language"; min?: number };

/**
 * Fact kinds matching checks. Degree is stored but not checked: nearly every CV
 * meets "a degree", so on the recall gate it added 2 good CVs for 444 more
 * reviews (docs/search-meaning-study.md §10).
 */
export const FACTS = {
  kinds: new Set<FactRule["kind"]>(["years", "shift", "language"]),
};

export function factRule(requirement: string, languages: string[] = []): FactRule | null {
  const r = readRule(requirement, languages);
  return r && FACTS.kinds.has(r.kind) ? r : null;
}

function readRule(requirement: string, languages: string[]): FactRule | null {
  const t = requirement.toLowerCase();
  if (languages.length) {
    const min = requiredLevel(requirement);
    return min ? { kind: "language", min } : { kind: "language" };
  }
  const y =
    /(\d{1,2})\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*\d{1,2}\s*)?(?:years?|yrs?|jahre?n?|años)/.exec(t);
  if (y) return { kind: "years", min: Number(y[1]) };
  if (SHIFT.test(t)) return { kind: "shift" };
  if (/\b(phd|doctorate)\b/.test(t)) return { kind: "degree", level: 3 };
  if (/\b(master'?s?|msc|m\.sc|mba)\b/.test(t)) return { kind: "degree", level: 2 };
  if (
    /\b(bachelor'?s?|bsc|b\.sc|degree|graduate[ds]?|diploma|background in (science|engineering)|university)\b/.test(
      t,
    )
  )
    return { kind: "degree", level: 1 };
  return null;
}

export type CandidateFacts = {
  /** Years per concept id, plus 'total'. */
  years: Map<string, number>;
  degree: number;
  shift: boolean;
  /** CEFR level (1–6) per language concept, when the CV states one. */
  langLevel?: Map<string, number>;
};

/** Whether facts meet a rule; `concepts` are the requirement's field concepts. */
export function meetsRule(
  rule: FactRule,
  facts: CandidateFacts | undefined,
  concepts: string[],
  has: (conceptId: string) => boolean,
  languages: string[] = [],
  experienceYears = 0,
): boolean {
  if (rule.kind === "language")
    return (
      languages.length > 0 &&
      languages.every(
        (id) =>
          has(id) &&
          // A level the CV does not state is not a low level: left to the review.
          (!rule.min || (facts?.langLevel?.get(id) ?? rule.min) >= rule.min),
      )
    );
  if (!facts) return false;
  if (rule.kind === "shift") return facts.shift;
  if (rule.kind === "degree") return facts.degree >= rule.level;
  const inField = concepts.length
    ? Math.max(0, ...concepts.map((id) => facts.years.get(id) ?? 0))
    : Math.max(facts.years.get("total") ?? 0, experienceYears);
  return inField >= rule.min;
}

/** Rows of a query, or none when it fails (e.g. no vector extension). */
async function rowsOrNone<T>(q: ReturnType<typeof sql>): Promise<T[]> {
  try {
    return rowsOf<T>(await db.execute(q));
  } catch {
    return [];
  }
}

/** Build facts for an organisation's candidates (all, or `candidateIds`). */
export async function buildFacts(orgId: string, candidateIds?: string[]) {
  const only = (col: string) =>
    candidateIds ? sql`and ${sql.raw(col)} = any(${`{${candidateIds.join(",")}}`}::uuid[])` : sql``;
  const now = new Date();
  // Field concepts the organisation's requirements use, each with the concepts close to it.
  const fields = await rowsOrNone<{ field: string; near: string }>(
    sql`
      with f as (
        select distinct rc.concept_id from requirement_concepts rc
        join thesaurus_concepts c on c.id = rc.concept_id and c.kind not in ('language', 'organisation')
        where rc.org_id = ${orgId}::uuid)
      select f.concept_id as field, f.concept_id as near from f
      union
      select f.concept_id, v2.concept_id from f
      join concept_vectors v1 on v1.concept_id = f.concept_id and v1.org_id = ${orgId}::uuid
      join concept_vectors v2 on v2.org_id = ${orgId}::uuid and v2.concept_id <> v1.concept_id
        and 1 - (v1.embedding <=> v2.embedding) >= ${DOMAIN_BAR}`,
  );
  const fieldsOf = new Map<string, string[]>();
  for (const r of fields) fieldsOf.set(r.near, [...(fieldsOf.get(r.near) ?? []), r.field]);

  // Roles of the latest accepted CV, with dates.
  const roles = rowsOf<{
    id: string;
    candidate_id: string;
    version_id: string;
    text: string;
    start_text: string | null;
    end_text: string | null;
  }>(
    await db.execute(sql`
      select cl.id, cl.candidate_id, cl.version_id,
        coalesce(cl.raw_value, '') || ' ' || coalesce(cl.employer, '') || ' ' || cl.passage as text,
        cl.start_text, cl.end_text
      from candidate_claims cl
      join lateral (
        select v.id from candidate_cv_versions v
        where v.org_id = cl.org_id and v.candidate_id = cl.candidate_id and v.accepted
        order by v.created_at desc limit 1) v on v.id = cl.version_id
      where cl.org_id = ${orgId}::uuid and cl.claim_type = 'role' ${only("cl.candidate_id")}`),
  );
  // Concepts each role claim shows through its terms (labels and meaning links).
  const termConcepts = await rowsOrNone<{ claim_id: string; concept_id: string }>(
    sql`
      select distinct t.claim_id, l.concept_id from candidate_terms t
      join candidate_claims cl on cl.id = t.claim_id and cl.claim_type = 'role'
      join thesaurus_labels l on l.text_norm = t.term_norm
        and (l.org_id = ${orgId}::uuid or l.org_id is null) and l.type <> 'hidden'
        and l.trust in ('evidence', 'approved')
      where t.org_id = ${orgId}::uuid ${only("t.candidate_id")}
      union
      select distinct t.claim_id, m.concept_id from candidate_terms t
      join candidate_claims cl on cl.id = t.claim_id and cl.claim_type = 'role'
      join term_concept_links m on m.org_id = t.org_id and m.term_norm = t.term_norm
        and m.similarity >= 0.85
      where t.org_id = ${orgId}::uuid ${only("t.candidate_id")}`,
  );
  const byClaim = new Map<string, Set<string>>();
  for (const r of termConcepts)
    byClaim.set(r.claim_id, (byClaim.get(r.claim_id) ?? new Set()).add(r.concept_id));
  // Plus any label of a near-field concept written in the role itself (title, employer, passage).
  const nearIds = [...fieldsOf.keys()];
  const labels = nearIds.length
    ? rowsOf<{ concept_id: string; text: string; case_sensitive: boolean }>(
        await db.execute(sql`
          select distinct l.concept_id, l.text, l.case_sensitive from thesaurus_labels l
          where (l.org_id = ${orgId}::uuid or l.org_id is null)
            and l.concept_id = any(${`{${nearIds.join(",")}}`}::uuid[])
            and l.type <> 'hidden' and l.trust in ('evidence', 'approved') and length(l.text) >= 2`),
      )
    : [];
  const match = labelMatcher(labels);

  type Acc = {
    version: string;
    spans: Map<string, [number, number][]>;
    all: [number, number][];
    why: Map<string, string>;
  };
  const acc = new Map<string, Acc>();
  for (const r of roles) {
    const end =
      parseMonth(r.end_text, now) ?? (r.start_text ? parseMonth(r.start_text, now) : null);
    const start = parseMonth(r.start_text, now);
    if (start === null || end === null || end < start || end - start > 600) continue;
    const a: Acc = acc.get(r.candidate_id) ?? {
      version: r.version_id,
      spans: new Map(),
      all: [],
      why: new Map(),
    };
    a.all.push([start, end]);
    const shown = new Set([...(byClaim.get(r.id) ?? []), ...match(r.text)]);
    const hit = new Set<string>();
    for (const c of shown) for (const f of fieldsOf.get(c) ?? []) hit.add(f);
    for (const f of hit) {
      a.spans.set(f, [...(a.spans.get(f) ?? []), [start, end]]);
      if (!a.why.has(f)) a.why.set(f, r.text.slice(0, 160));
    }
    acc.set(r.candidate_id, a);
  }

  const people = rowsOf<{ id: string; version_id: string; education: string | null; text: string }>(
    await db.execute(sql`
      select c.id, v.id as version_id, c.education,
        left(coalesce(c.resume_text, ''), 30000) as text
      from candidates c
      join lateral (
        select v.id from candidate_cv_versions v
        where v.org_id = c.org_id and v.candidate_id = c.id and v.accepted
        order by v.created_at desc limit 1) v on true
      where c.org_id = ${orgId}::uuid and c.merged_into_id is null ${only("c.id")}`),
  );
  const rows: {
    candidate_id: string;
    version_id: string;
    kind: string;
    key: string;
    value: number;
    evidence: string | null;
  }[] = [];
  // Language names (organisation and platform), to read the level written next to each.
  const langLabels = rowsOf<{ concept_id: string; text: string; case_sensitive: boolean }>(
    await db.execute(sql`
      select distinct l.concept_id, l.text, l.case_sensitive from thesaurus_labels l
      join thesaurus_concepts c on c.id = l.concept_id and c.kind = 'language'
        and (c.org_id = ${orgId}::uuid or c.org_id is null)
      where (l.org_id = ${orgId}::uuid or l.org_id is null)
        and l.type <> 'hidden' and l.trust <> 'blocked' and length(l.text) >= 3`),
  );
  const langMatch = labelMatcher(langLabels);
  for (const p of people) {
    for (const [conceptId, lv] of languageLevels(p.text, langMatch))
      rows.push({
        candidate_id: p.id,
        version_id: p.version_id,
        kind: "lang_level",
        key: conceptId,
        value: lv.level,
        evidence: lv.evidence,
      });
    const a = acc.get(p.id);
    if (a) {
      rows.push({
        candidate_id: p.id,
        version_id: p.version_id,
        kind: "years",
        key: "total",
        value: Math.round((mergedMonths(a.all) / 12) * 10) / 10,
        evidence: null,
      });
      for (const [f, spans] of a.spans)
        rows.push({
          candidate_id: p.id,
          version_id: p.version_id,
          kind: "years",
          key: f,
          value: Math.round((mergedMonths(spans) / 12) * 10) / 10,
          evidence: a.why.get(f) ?? null,
        });
    }
    const level = degreeLevel(p.education ?? "") || degreeLevel(p.text.slice(0, 20000));
    if (level)
      rows.push({
        candidate_id: p.id,
        version_id: p.version_id,
        kind: "degree",
        key: "level",
        value: level,
        evidence: (p.education ?? "").slice(0, 160) || null,
      });
    const shift = SHIFT.exec(p.text);
    if (shift)
      rows.push({
        candidate_id: p.id,
        version_id: p.version_id,
        kind: "shift",
        key: "any",
        value: 1,
        evidence: p.text
          .slice(Math.max(0, shift.index - 60), shift.index + 60)
          .replace(/\s+/g, " "),
      });
  }

  await db.transaction(async (tx) => {
    await tx.execute(
      sql`delete from candidate_facts where org_id = ${orgId}::uuid ${only("candidate_id")}`,
    );
    for (let i = 0; i < rows.length; i += 2000)
      await tx.execute(sql`
        insert into candidate_facts (org_id, candidate_id, version_id, kind, key, value, evidence)
        values ${sql.join(
          rows
            .slice(i, i + 2000)
            .map(
              (r) =>
                sql`(${orgId}::uuid, ${r.candidate_id}::uuid, ${r.version_id}::uuid, ${r.kind}, ${r.key}, ${r.value}, ${r.evidence})`,
            ),
          sql`, `,
        )}
        on conflict do nothing`);
  });
  return { candidates: people.length, facts: rows.length };
}

/** Facts of these candidates, for matching. */
export async function factsFor(orgId: string, candidateIds: string[]) {
  const out = new Map<string, CandidateFacts>();
  for (let i = 0; i < candidateIds.length; i += 1000) {
    const part = rowsOf<{ candidate_id: string; kind: string; key: string; value: string }>(
      await db.execute(sql`
        select candidate_id, kind, key, value from candidate_facts
        where org_id = ${orgId}::uuid
          and candidate_id = any(${`{${candidateIds.slice(i, i + 1000).join(",")}}`}::uuid[])`),
    );
    for (const r of part) {
      const f: CandidateFacts = out.get(r.candidate_id) ?? {
        years: new Map(),
        degree: 0,
        shift: false,
        langLevel: new Map(),
      };
      if (r.kind === "years") f.years.set(r.key, Number(r.value));
      else if (r.kind === "lang_level") f.langLevel!.set(r.key, Number(r.value));
      else if (r.kind === "degree") f.degree = Number(r.value);
      else if (r.kind === "shift") f.shift = true;
      out.set(r.candidate_id, f);
    }
  }
  return out;
}

/**
 * The CEFR level stated for each language a CV names: the line a language
 * appears on, read up to the next language on that line ("German C1, English
 * B2" gives each its own). The highest level stated per language wins.
 */
export function languageLevels(
  text: string,
  match: (text: string) => Set<string>,
): Map<string, { level: number; evidence: string }> {
  const out = new Map<string, { level: number; evidence: string }>();
  for (const line of text.split(/\n|\r|•|·|;|\|/)) {
    if (line.length > 200) continue;
    // Split the line at each language name so a level reads with its own language.
    const parts = line.split(/,|\band\b|\//);
    let carry: string[] = [];
    for (const part of parts) {
      const ids = [...match(part)];
      if (ids.length) carry = ids;
      const level = readLevel(part);
      if (!level || !carry.length) continue;
      for (const id of carry) {
        const prev = out.get(id);
        if (!prev || level > prev.level)
          out.set(id, { level, evidence: line.trim().slice(0, 160) });
      }
      if (!ids.length) carry = [];
    }
  }
  return out;
}
