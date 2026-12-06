/**
 * The organisation ontology's skills as thesaurus concepts — the same concepts
 * matching, search and the copilot use (docs/search-meaning-study.md §7–8).
 *
 * - Demand: requisitions whose requirements link to the concept
 *   (requirement_concepts).
 * - Supply: candidates whose CVs show it (candidate_concepts, the concept
 *   index).
 * - Families: concepts grouped by meaning — k-means over the concept vectors
 *   already stored for the meaning links — each family named after its most
 *   used, most central domain concept. No word list or pattern decides a
 *   family, so any organisation in any industry gets its own.
 *
 * No AI call: everything reads what the platform has already built. Every
 * query carries the organisation predicate.
 */
import { sql } from "drizzle-orm";

import { db } from "../db";
import { rowsOf } from "../thesaurus/thesaurus.server";
import type { OntologyCandidate, OntologyConcepts, OntologyRequisition } from "@/lib/org-ontology";

/** Concept kinds that are not skills on the map. */
const NOT_SKILLS = ["organisation", "title"];
/** A concept only CVs show needs this many candidates to be in the index at all. */
export const MIN_SUPPLY = 1;
const COLORS = [
  "#c06cff",
  "#6c8cff",
  "#f6ad55",
  "#68d391",
  "#f687b3",
  "#90cdf4",
  "#fbd38d",
  "#fc8181",
  "#81e6d9",
];
export const OTHER = "Other";
/** Kinds that form a family of their own, whatever their vectors say. */
const KIND_FAMILY: Record<string, string> = {
  language: "Languages",
  qualification: "Qualifications",
  certification: "Qualifications",
};

export type ConceptOntologyInput = {
  requisitions: OntologyRequisition[];
  candidates: OntologyCandidate[];
  concepts: OntologyConcepts;
};

type Used = { id: string; label: string; kind: string; demand: number; supply: number };

/** The concept-mode inputs, or null when this organisation has no concept index yet. */
export async function loadConceptInputs(
  orgId: string,
  since: Date,
): Promise<ConceptOntologyInput | null> {
  const used = rowsOf<Used>(
    await db.execute(sql`
      with d as (
        select rc.concept_id, count(distinct rc.requisition_id)::int as n
        from requirement_concepts rc
        join requisitions r on r.id = rc.requisition_id and r.org_id = rc.org_id
        where rc.org_id = ${orgId}::uuid and r.created_at >= ${since.toISOString()}::timestamptz
        group by 1),
      s as (
        select cc.concept_id, count(*)::int as n from candidate_concepts cc
        where cc.org_id = ${orgId}::uuid group by 1)
      select c.id, c.label, c.kind, coalesce(d.n, 0) as demand, coalesce(s.n, 0) as supply
      from thesaurus_concepts c
      left join d on d.concept_id = c.id
      left join s on s.concept_id = c.id
      where (c.org_id = ${orgId}::uuid or c.org_id is null)
        and c.kind <> all(${`{${NOT_SKILLS.join(",")}}`}::text[])
        and (coalesce(d.n, 0) > 0 or coalesce(s.n, 0) >= ${MIN_SUPPLY})`),
  );
  if (!used.some((u) => u.supply > 0)) return null;
  const ids = `{${used.map((u) => u.id).join(",")}}`;
  const label = new Map(used.map((u) => [u.id, u.label]));

  const [reqRows, candRows, aliasRows, vecRows] = await Promise.all([
    db.execute(sql`
      select r.id, r.title, r.created_at, array_agg(distinct rc.concept_id) as concepts
      from requisitions r
      join requirement_concepts rc on rc.requisition_id = r.id and rc.org_id = r.org_id
      where r.org_id = ${orgId}::uuid and r.created_at >= ${since.toISOString()}::timestamptz
        and rc.concept_id = any(${ids}::uuid[])
      group by r.id`),
    db.execute(sql`
      select c.created_at, array_agg(cc.concept_id) as concepts
      from candidate_concepts cc
      join candidates c on c.id = cc.candidate_id and c.org_id = cc.org_id
      where cc.org_id = ${orgId}::uuid and c.merged_into_id is null
        and cc.concept_id = any(${ids}::uuid[])
      group by c.id`),
    db.execute(sql`
      select l.concept_id, array_agg(l.text order by l.evidence desc) as texts
      from thesaurus_labels l
      where (l.org_id = ${orgId}::uuid or l.org_id is null)
        and l.concept_id = any(${ids}::uuid[]) and l.type <> 'hidden'
      group by 1`),
    db.execute(sql`
      select v.concept_id, v.embedding::text as e from concept_vectors v
      where (v.org_id = ${orgId}::uuid or v.org_id is null)
        and v.concept_id = any(${ids}::uuid[])`),
  ]);

  const labelsOf = (cs: string[]) => cs.map((c) => label.get(c)).filter((x): x is string => !!x);
  const requisitions = rowsOf<{
    id: string;
    title: string;
    created_at: string | Date;
    concepts: string[];
  }>(reqRows).map((r) => ({
    id: r.id,
    title: r.title,
    skills: labelsOf(r.concepts),
    createdAt: new Date(r.created_at),
  }));
  const candidates = rowsOf<{ created_at: string | Date; concepts: string[] }>(candRows).map(
    (c) => ({ skills: labelsOf(c.concepts), createdAt: new Date(c.created_at) }),
  );

  const aliases: Record<string, string[]> = {};
  for (const a of rowsOf<{ concept_id: string; texts: string[] }>(aliasRows)) {
    const l = label.get(a.concept_id);
    if (!l) continue;
    const seen = new Set([l.toLowerCase()]);
    aliases[l.toLowerCase()] = a.texts
      .filter((t) => !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()))
      .slice(0, 6);
  }

  const vectors = new Map<string, Float32Array>();
  for (const v of rowsOf<{ concept_id: string; e: string }>(vecRows))
    vectors.set(v.concept_id, unit(Float32Array.from(JSON.parse(v.e) as number[])));
  const families = groupByMeaning(used, vectors);
  placeByCompany(used, families, candidates);
  return {
    requisitions,
    candidates,
    concepts: {
      families: families.names.map((name, i) => ({ name, color: COLORS[i % COLORS.length]! })),
      familyOf: Object.fromEntries(
        used.map((u) => [u.label.toLowerCase(), families.of.get(u.id) ?? OTHER]),
      ),
      aliases,
    },
  };
}

/**
 * Concepts with no vector yet (embeddings unavailable, or not run): placed in
 * the family their CVs' other concepts mostly sit in — the company a skill
 * keeps in this organisation's own CVs. No AI; vectors replace it when the
 * offline run embeds them.
 */
export function placeByCompany(
  used: Used[],
  families: { names: string[]; of: Map<string, string> },
  candidates: { skills: string[] }[],
) {
  const idOf = new Map(used.map((u) => [u.label, u.id]));
  const open = new Set(used.filter((u) => !families.of.has(u.id)).map((u) => u.label));
  if (!open.size) return;
  const votes = new Map<string, Map<string, number>>();
  for (const c of candidates) {
    const placed = c.skills
      .map((l) => families.of.get(idOf.get(l) ?? ""))
      .filter((f): f is string => !!f);
    if (!placed.length) continue;
    for (const l of c.skills) {
      if (!open.has(l)) continue;
      const v = votes.get(l) ?? new Map<string, number>();
      for (const f of placed) v.set(f, (v.get(f) ?? 0) + 1 / placed.length);
      votes.set(l, v);
    }
  }
  for (const [l, v] of votes) {
    const best = [...v.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best) families.of.set(idOf.get(l)!, best[0]);
  }
  if (!used.some((u) => !families.of.has(u.id)))
    families.names.splice(
      families.names.indexOf(OTHER) >>> 0,
      families.names.includes(OTHER) ? 1 : 0,
    );
}

function unit(v: Float32Array) {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i]! /= n;
  return v;
}
const dot = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
};
const weight = (u: Used) => u.demand * 20 + u.supply;

/**
 * Families by meaning: spherical k-means over the concept vectors, weighted by
 * use, seeded deterministically (most used first, then farthest away), so the
 * same data always gives the same map. Concepts without a vector go to Other.
 */
export function groupByMeaning(
  used: Used[],
  vectors: Map<string, Float32Array>,
): { names: string[]; of: Map<string, string> } {
  const of = new Map<string, string>();
  const kindNames: string[] = [];
  for (const u of used) {
    const f = KIND_FAMILY[u.kind];
    if (!f) continue;
    of.set(u.id, f);
    if (!kindNames.includes(f)) kindNames.push(f);
  }
  const pts = used
    .filter((u) => !KIND_FAMILY[u.kind] && vectors.has(u.id))
    .sort((a, b) => weight(b) - weight(a));
  if (pts.length < 2) return { names: [...kindNames, ...(pts.length ? [OTHER] : [])], of };
  const k = Math.max(
    2,
    Math.min(COLORS.length - kindNames.length, Math.round(Math.sqrt(pts.length / 25))),
  );
  const V = pts.map((u) => vectors.get(u.id)!);
  const W = pts.map((u) => Math.log1p(weight(u)));
  // seeds: the most used concept, then repeatedly the used concept least like any seed
  const centres: Float32Array[] = [Float32Array.from(V[0]!)];
  while (centres.length < k) {
    let best = -1,
      bestScore = -Infinity;
    for (let i = 0; i < V.length; i++) {
      const near = Math.max(...centres.map((c) => dot(c, V[i]!)));
      const score = (1 - near) * W[i]!;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    centres.push(Float32Array.from(V[best]!));
  }
  const assign = new Array<number>(V.length).fill(0);
  for (let iter = 0; iter < 25; iter++) {
    let moved = 0;
    for (let i = 0; i < V.length; i++) {
      let bi = 0,
        bs = -Infinity;
      for (let c = 0; c < k; c++) {
        const s = dot(centres[c]!, V[i]!);
        if (s > bs) {
          bs = s;
          bi = c;
        }
      }
      if (assign[i] !== bi) {
        assign[i] = bi;
        moved++;
      }
    }
    for (let c = 0; c < k; c++) {
      const sum = new Float32Array(V[0]!.length);
      for (let i = 0; i < V.length; i++)
        if (assign[i] === c) for (let d = 0; d < sum.length; d++) sum[d]! += V[i]![d]! * W[i]!;
      if (sum.some((x) => x !== 0)) centres[c] = unit(sum);
    }
    if (!moved && iter) break;
  }
  // name: the domain concept (else any) with the most use near the centre
  const names: string[] = [];
  const taken = new Set<string>();
  const nameOf: string[] = [];
  for (let c = 0; c < k; c++) {
    const members = pts.map((u, i) => ({ u, i })).filter((x) => assign[x.i] === c);
    // the most used, most central members; a domain among them names it best
    const central = members
      .filter((x) => !taken.has(x.u.label.toLowerCase()))
      .map((x) => ({ ...x, s: dot(centres[c]!, V[x.i]!) ** 4 * W[x.i]! }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 8);
    const pick = central.find((x) => x.u.kind === "domain") ?? central[0];
    const raw = pick?.u.label ?? `${OTHER} ${c + 1}`;
    const name = raw.charAt(0).toUpperCase() + raw.slice(1);
    taken.add(name.toLowerCase());
    nameOf[c] = name;
    if (members.length) names.push(name);
  }
  pts.forEach((u, i) => of.set(u.id, nameOf[assign[i]!]!));
  names.push(...kindNames);
  if (used.some((u) => !of.has(u.id))) names.push(OTHER);
  return { names, of };
}

export type MeaningHits = {
  /** Concepts nearest in meaning to what was typed, with their pool counts. */
  concepts: { name: string; similarity: number; supply: number }[];
  /** CV words containing what was typed, and the concept each is linked to, if any. */
  terms: { term: string; candidates: number; concept: string | null }[];
};

const hitCache = new Map<string, { at: number; hits: MeaningHits }>();
const HIT_TTL = 10 * 60_000;
/** Nearest concepts must be at least this close to count. */
export const SEARCH_FLOOR = 0.6;

/**
 * Search the ontology by meaning: what was typed is embedded once (gateway,
 * `term_embed`) and matched to the nearest concepts the organisation uses,
 * plus the raw CV words that contain it — so "LSTM" finds Neural Networks and
 * "RNN" shows the CVs that name it even before it is a concept.
 */
export async function searchMeaning(orgId: string, q: string): Promise<MeaningHits> {
  const text = q.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 80);
  if (text.length < 2) return { concepts: [], terms: [] };
  const key = `${orgId}:${text}`;
  const cached = hitCache.get(key);
  if (cached && Date.now() - cached.at < HIT_TTL) return cached.hits;

  const esc = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = `(^|[^a-z0-9])${esc}s?([^a-z0-9]|$)`;
  const termRows = rowsOf<{ term: string; n: number; concept: string | null }>(
    await db.execute(sql`
      select t.term_norm as term, count(distinct t.candidate_id)::int as n,
        (select c.label from term_concept_links k join thesaurus_concepts c on c.id = k.concept_id
          where k.org_id = t.org_id and k.term_norm = t.term_norm
          order by k.similarity desc limit 1) as concept
      from candidate_terms t
      where t.org_id = ${orgId}::uuid and t.term_norm ~ ${word}
      group by t.org_id, t.term_norm order by n desc limit 8`),
  );

  // context from the organisation's own CVs: the words used in the same claims
  // as the typed one — an abbreviation alone (RAN, RNN) says too little
  const ctx = rowsOf<{ term: string }>(
    await db.execute(sql`
      select o.term_norm as term from candidate_terms t
      join candidate_terms o on o.claim_id = t.claim_id and o.org_id = t.org_id
        and o.term_norm !~ ${word}
      where t.org_id = ${orgId}::uuid and t.term_norm ~ ${word}
      group by o.term_norm order by count(*) desc limit 8`),
  ).map((r) => r.term);
  let concepts: MeaningHits["concepts"] = [];
  const { aiEmbed } = await import("@/lib/ai-gateway.server");
  const emb = await aiEmbed({
    orgId,
    feature: "term_embed",
    texts: [ctx.length ? `${text} (with ${ctx.join(", ")})` : text],
  });
  if (emb.ok && emb.vectors[0]) {
    const v = `[${emb.vectors[0].join(",")}]`;
    concepts = rowsOf<{ name: string; similarity: number; supply: number }>(
      await db.execute(sql`
        select near.label as name, near.similarity,
          (select count(*)::int from candidate_concepts cc
            where cc.org_id = ${orgId}::uuid and cc.concept_id = near.id) as supply
        from (
          select c.id, c.label, c.org_id, c.kind,
            (1 - (v.embedding <=> ${v}::vector))::float as similarity
          from concept_vectors v join thesaurus_concepts c on c.id = v.concept_id
          order by v.embedding <=> ${v}::vector limit 60) near
        where (near.org_id = ${orgId}::uuid or near.org_id is null)
          and near.kind <> all(${`{${NOT_SKILLS.join(",")}}`}::text[])
          and near.similarity >= ${SEARCH_FLOOR}
        order by near.similarity desc limit 12`),
    )
      .filter((c) => c.supply > 0)
      .slice(0, 6);
  }
  // no embedding (provider down or without one): the concepts that keep company
  // with the typed word in this organisation's CVs, most distinctive first
  if (!emb.ok) concepts = await companyOf(orgId, word);
  const hits = {
    concepts,
    terms: termRows.map((t) => ({ term: t.term, candidates: t.n, concept: t.concept })),
  };
  if (hitCache.size > 2000) hitCache.clear();
  hitCache.set(key, { at: Date.now(), hits });
  return hits;
}

/** Concepts over-represented among the CVs whose terms contain the word (no AI). */
async function companyOf(orgId: string, word: string): Promise<MeaningHits["concepts"]> {
  const rows = rowsOf<{ name: string; n: number; supply: number; base: number }>(
    await db.execute(sql`
      with hit as (
        select distinct candidate_id from candidate_terms
        where org_id = ${orgId}::uuid and term_norm ~ ${word}),
      total as (select count(distinct candidate_id)::float as n from candidate_concepts
        where org_id = ${orgId}::uuid)
      select c.label as name, count(*)::int as n,
        (select count(*)::int from candidate_concepts x
          where x.org_id = ${orgId}::uuid and x.concept_id = c.id) as supply,
        (select count(*)::float from hit) as base
      from candidate_concepts cc
      join hit h on h.candidate_id = cc.candidate_id
      join thesaurus_concepts c on c.id = cc.concept_id
      where cc.org_id = ${orgId}::uuid
        and c.kind <> all(${`{${NOT_SKILLS.join(",")},language}`}::text[])
      group by c.id, c.label
      order by count(*) * ln((select n from total) / greatest(1,
        (select count(*) from candidate_concepts x
          where x.org_id = ${orgId}::uuid and x.concept_id = c.id))) desc
      limit 6`),
  );
  return rows.map((r) => ({
    name: r.name,
    similarity: r.base ? Math.min(0.99, r.n / r.base) : 0,
    supply: r.supply,
  }));
}
