/**
 * Meaning search for the Talent pool search box — thesaurus and embeddings
 * only, no pattern matching (docs/search-meaning-study.md §8).
 *
 * A query is read three ways and the answer is every candidate any of them
 * finds:
 *   1. The thesaurus concept it names (label lookup, `resolveText`).
 *   2. Concepts whose embedding sits close to the query's ("optimisation" →
 *      Optimization, "team lead" → Team Lead and Team Leader).
 *   3. CV terms whose embedding sits close to the query's — the terms the CV
 *      reader extracted from each CV (`candidate_terms`), so "Team Leader",
 *      "fibre-optic" or "LLMs" in a CV are found even when no concept or
 *      label names them.
 * Concepts reach CVs through the concept index (`candidate_concepts`, which
 * already holds label, claim, AI and meaning hits); terms reach them through
 * `candidate_terms`. The query is embedded once through the AI gateway
 * (feature `term_embed`), or not at all when a CV already used the same term.
 */
import { sql } from "drizzle-orm";

import { normTerm } from "@/lib/term-norm";
import { db } from "../db";
import { log } from "../log";
import { MEANING } from "./meaning.server";
import { resolveTyped, rowsOf } from "./thesaurus.server";

/**
 * Similarity bars: the bar the concept index links CV terms to concepts at
 * (MEANING.bar), so the search box and matching read meaning the same way.
 */
export const SEMANTIC = {
  conceptBar: MEANING.bar,
  termBar: MEANING.bar,
  /** Nearest neighbours read per query before the bar is applied. */
  concepts: 25,
  terms: 300,
};

export type SemanticMatch = {
  asked: string;
  /** Concept the query names in the thesaurus, if any. */
  named: string | null;
  /** Concepts the query reaches (named + nearest above the bar). */
  concepts: { id: string; label: string; similarity: number }[];
  /** CV terms the query reaches by meaning. */
  terms: { term: string; similarity: number }[];
  candidateIds: Set<string>;
  /**
   * How closely each candidate answers the query: the closest concept or CV
   * term that reached them (0–1), plus 0.01 per further hit (up to 0.1).
   */
  relevance: Map<string, number>;
  /**
   * Parts of the search that could not run, so the person is told instead of
   * silently seeing fewer people: "thesaurus" (concept lookup), "meaning"
   * (the query embedding or the nearest-neighbour read), "index" (the CV
   * lookup itself; nobody was found by CV content).
   */
  unavailable: SearchPart[];
};

export type SearchPart = "thesaurus" | "meaning" | "index";

/** Query embeddings already fetched, per organisation and term (bounded). */
const vectors = new Map<string, string>();
const VECTOR_CACHE = 1000;

async function queryVector(
  orgId: string,
  text: string,
): Promise<{ v: string | null; failed: boolean }> {
  const norm = normTerm(text);
  const key = `${orgId}\u0000${norm}`;
  const cached = vectors.get(key);
  if (cached) return { v: cached, failed: false };
  const [stored] = rowsOf<{ v: string }>(
    await db.execute(
      sql`select embedding::text as v from term_vectors where org_id = ${orgId}::uuid and term_norm = ${norm}`,
    ),
  );
  let v = stored?.v ?? null;
  if (!v) {
    const { aiEmbed } = await import("@/lib/ai-gateway.server");
    const r = await aiEmbed({ orgId, feature: "term_embed", texts: [text] });
    if (!r.ok || !r.vectors[0]) {
      log.warn("semantic_search.embed_failed", {
        org_id: orgId,
        error_message: r.ok ? "" : r.message,
      });
      return { v: null, failed: true };
    }
    v = `[${r.vectors[0].join(",")}]`;
  }
  if (vectors.size >= VECTOR_CACHE) vectors.delete(vectors.keys().next().value!);
  vectors.set(key, v);
  return { v, failed: false };
}

/**
 * Every candidate the query reaches by thesaurus or meaning, with how closely.
 * Never throws: a part that fails is named in `unavailable` and the rest still
 * answers.
 */
export async function semanticMatch(orgId: string, text: string): Promise<SemanticMatch> {
  const asked = text.trim();
  const out: SemanticMatch = {
    asked,
    named: null,
    concepts: [],
    terms: [],
    candidateIds: new Set(),
    relevance: new Map(),
    unavailable: [],
  };
  if (asked.length < 2) return out;
  try {
    const named = await resolveTyped(orgId, asked);
    if (named) {
      out.named = named.label;
      for (const id of named.concepts) out.concepts.push({ id, label: named.label, similarity: 1 });
    }
  } catch (e) {
    out.unavailable.push("thesaurus");
    log.warn("semantic_search.thesaurus_failed", { org_id: orgId, error: e as Error });
  }
  try {
    const { v, failed } = await queryVector(orgId, asked);
    if (failed) out.unavailable.push("meaning");
    if (v) {
      await db.transaction(async (tx) => {
        await tx.execute(sql`set local hnsw.ef_search = 200`);
        await tx.execute(sql`set local hnsw.iterative_scan = relaxed_order`);
        const near = rowsOf<{ id: string; label: string; sim: number }>(
          await tx.execute(sql`
            select concept_id as id, label, 1 - (embedding <=> ${v}::vector) as sim
            from concept_vectors
            where org_id = ${orgId}::uuid or org_id is null
            order by embedding <=> ${v}::vector
            limit ${SEMANTIC.concepts}`),
        );
        for (const c of near)
          if (c.sim >= SEMANTIC.conceptBar && !out.concepts.some((x) => x.id === c.id))
            out.concepts.push({ id: c.id, label: c.label, similarity: Number(c.sim) });
        const terms = rowsOf<{ term: string; sim: number }>(
          await tx.execute(sql`
            select term_norm as term, 1 - (embedding <=> ${v}::vector) as sim
            from term_vectors
            where org_id = ${orgId}::uuid
            order by embedding <=> ${v}::vector
            limit ${SEMANTIC.terms}`),
        );
        out.terms = terms
          .filter((t) => t.sim >= SEMANTIC.termBar)
          .map((t) => ({ term: t.term, similarity: Number(t.sim) }));
      });
    }
  } catch (e) {
    if (!out.unavailable.includes("meaning")) out.unavailable.push("meaning");
    log.warn("semantic_search.meaning_failed", { org_id: orgId, error: e as Error });
  }
  // A term spelled exactly as asked is the query itself, embedding or not.
  const own = normTerm(asked);
  const ownTerm = out.terms.find((t) => t.term === own);
  if (ownTerm) ownTerm.similarity = 1;
  else out.terms.push({ term: own, similarity: 1 });

  try {
    const arr = (xs: string[]) =>
      `{${xs.map((x) => `"${x.split("\\").join("\\\\").split('"').join('\\"')}"`).join(",")}}`;
    const conceptIds = arr(out.concepts.map((c) => c.id));
    const conceptSims = `{${out.concepts.map((c) => c.similarity).join(",")}}`;
    const termList = arr(out.terms.map((t) => t.term));
    const termSims = `{${out.terms.map((t) => t.similarity).join(",")}}`;
    const hits = rowsOf<{ id: string; best: number; n: number }>(
      await db.execute(sql`
        with qc as (
          select * from unnest(${conceptIds}::uuid[], ${conceptSims}::float8[]) as q(id, sim)
        ), qt as (
          select * from unnest(${termList}::text[], ${termSims}::float8[]) as q(term, sim)
        ), x as (
          select cc.candidate_id as id, qc.sim from candidate_concepts cc
          join qc on qc.id = cc.concept_id
          where cc.org_id = ${orgId}::uuid and cc.source <> 'competency'
          union all
          select ct.candidate_id, qt.sim from candidate_terms ct
          join qt on qt.term = ct.term_norm
          where ct.org_id = ${orgId}::uuid
        )
        select x.id, max(x.sim)::float8 as best, count(*)::int as n from x
        join candidates c on c.id = x.id and c.merged_into_id is null
        group by x.id`),
    );
    for (const h of hits) {
      out.candidateIds.add(h.id);
      out.relevance.set(h.id, Number(h.best) + Math.min(Number(h.n) - 1, 10) * 0.01);
    }
  } catch (e) {
    out.unavailable.push("index");
    log.warn("semantic_search.failed", { org_id: orgId, error: e as Error });
  }
  return out;
}
