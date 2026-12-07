/**
 * Meaning search (docs/search-meaning-study.md §8).
 *
 * Every distinct CV term and every concept name is embedded once through the
 * AI gateway (`aiEmbed`, feature `term_embed`). Each term is linked to its
 * nearest concept by cosine similarity in pgvector; the concept index rebuild
 * (src/server/candidates/concept-index.server.ts) reads the links above
 * `MEANING.bar`, so "RAN optimisation" reaches Radio Access Network even when
 * no label spells it. New terms and concepts are embedded as they appear;
 * links and rebuilds need no AI.
 */
import { sql } from "drizzle-orm";

import { db } from "../db";
import { log } from "../log";
import { rowsOf } from "./thesaurus.server";

/** Lowest similarity stored as a link (the rebuild applies `MEANING.bar`). */
export const LINK_FLOOR = 0.7;
/** Similarity a term needs to count as its nearest concept — tuned on the recall gate. */
export const MEANING = { bar: 0.85 };
const CHUNK = 500;

const vec = (v: number[]) => `[${v.join(",")}]`;

async function embedInto(
  orgId: string,
  items: { key: string; text: string }[],
  write: (rows: { key: string; text: string; v: number[] }[]) => Promise<void>,
): Promise<{ embedded: number; failed: boolean }> {
  const { aiEmbed } = await import("@/lib/ai-gateway.server");
  let embedded = 0;
  for (let i = 0; i < items.length; i += CHUNK) {
    const part = items.slice(i, i + CHUNK);
    const r = await aiEmbed({ orgId, feature: "term_embed", texts: part.map((p) => p.text) });
    if (!r.ok) {
      log.warn("meaning.embed_failed", { org_id: orgId, error_message: r.message });
      return { embedded, failed: true };
    }
    await write(part.map((p, j) => ({ ...p, v: r.vectors[j]! })));
    embedded += part.length;
  }
  return { embedded, failed: false };
}

/** Embed CV terms the organisation has not embedded yet. */
export async function embedTerms(orgId: string, limit = 100_000) {
  const terms = rowsOf<{ n: string }>(
    await db.execute(sql`
      select distinct t.term_norm as n from candidate_terms t
      where t.org_id = ${orgId}::uuid
        and not exists (select 1 from term_vectors v where v.org_id = t.org_id and v.term_norm = t.term_norm)
      limit ${limit}`),
  ).map((r) => ({ key: r.n, text: r.n }));
  const res = await embedInto(orgId, terms, async (rows) => {
    await db.execute(sql`
      insert into term_vectors (org_id, term_norm, embedding)
      values ${sql.join(
        rows.map((r) => sql`(${orgId}::uuid, ${r.key}, ${vec(r.v)}::vector)`),
        sql`, `,
      )}
      on conflict do nothing`);
  });
  return { ...res, keys: terms.slice(0, res.embedded).map((t) => t.key) };
}

/** Embed the organisation's (and platform) concepts not embedded yet. */
export async function embedConcepts(orgId: string) {
  const concepts = rowsOf<{ id: string; label: string; org_id: string | null }>(
    await db.execute(sql`
      select c.id, c.label, c.org_id from thesaurus_concepts c
      where (c.org_id = ${orgId}::uuid or c.org_id is null) and c.kind <> 'organisation'
        and not exists (select 1 from concept_vectors v where v.concept_id = c.id)`),
  );
  const orgOf = new Map(concepts.map((c) => [c.id, c.org_id]));
  return embedInto(
    orgId,
    concepts.map((c) => ({ key: c.id, text: c.label })),
    async (rows) => {
      await db.execute(sql`
        insert into concept_vectors (concept_id, org_id, label, embedding)
        values ${sql.join(
          rows.map(
            (r) =>
              sql`(${r.key}::uuid, ${orgOf.get(r.key) ?? null}::uuid, ${r.text}, ${vec(r.v)}::vector)`,
          ),
          sql`, `,
        )}
        on conflict (concept_id) do nothing`);
    },
  );
}

/** Terms linked per statement. */
const LINK_BATCH = 2000;

/**
 * Link every embedded term to its nearest concept (no AI). The nearest few
 * come from the HNSW index unfiltered (a filter would force a full scan); the
 * outer query keeps the closest one this organisation may use.
 */
export async function linkTerms(orgId: string, only?: string[]) {
  const list = (xs: string[]) => `{${xs.map((x) => `"${x.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
  if (only) {
    if (!only.length) return { links: 0 };
    await db.execute(
      sql`delete from term_concept_links where org_id = ${orgId}::uuid and term_norm = any(${list(only)}::text[])`,
    );
  } else await db.execute(sql`delete from term_concept_links where org_id = ${orgId}::uuid`);
  const terms =
    only ??
    rowsOf<{ n: string }>(
      await db.execute(
        sql`select term_norm as n from term_vectors where org_id = ${orgId}::uuid order by 1`,
      ),
    ).map((r) => r.n);
  for (let i = 0; i < terms.length; i += LINK_BATCH) {
    const part = terms.slice(i, i + LINK_BATCH);
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local statement_timeout = 0`);
      await tx.execute(sql`set local hnsw.ef_search = 100`);
      await tx.execute(sql`
        insert into term_concept_links (org_id, term_norm, concept_id, similarity)
        select distinct on (t.term_norm) t.org_id, t.term_norm, n.concept_id, n.sim
        from term_vectors t
        cross join lateral (
          select v.concept_id, v.org_id, 1 - (v.embedding <=> t.embedding) as sim
          from concept_vectors v
          order by v.embedding <=> t.embedding
          limit 8) n
        where t.org_id = ${orgId}::uuid
          and t.term_norm = any(${`{${part.map((x) => `"${x.replace(/["\\]/g, "\\$&")}"`).join(",")}}`}::text[])
          and (n.org_id = ${orgId}::uuid or n.org_id is null)
          and n.sim >= ${LINK_FLOOR}
        order by t.term_norm, n.sim desc`);
    });
  }
  const [r] = rowsOf<{ n: number }>(
    await db.execute(
      sql`select count(*)::int as n from term_concept_links where org_id = ${orgId}::uuid`,
    ),
  );
  return { links: r?.n ?? 0 };
}

/** A full relink put off this long runs anyway, even while a build is still adding concepts. */
const RELINK_MAX_DELAY_MS = 2 * 3600_000;

/**
 * Whether this tick runs the full relink: when one is owed (or new concepts make
 * one owed now) and the queues are empty, or it has been owed for two hours.
 * Returns when it fell due (kept for the cap) and whether to relink everything.
 */
export function relinkPlan(i: {
  changed: boolean;
  due: Date | null;
  settled: boolean;
  now?: number;
}): { full: boolean; due: Date | null } {
  const now = i.now ?? Date.now();
  const due = i.due ?? (i.changed ? new Date(now) : null);
  if (!due) return { full: false, due: null };
  const overdue = now - due.getTime() >= RELINK_MAX_DELAY_MS;
  return { full: i.settled || overdue, due };
}

async function relinkDue(orgId: string): Promise<Date | null> {
  const { orgInsightBuilds } = await import("@db/schema");
  const { eq } = await import("drizzle-orm");
  const [r] = await db
    .select({ due: orgInsightBuilds.relinkDueAt })
    .from(orgInsightBuilds)
    .where(eq(orgInsightBuilds.orgId, orgId));
  return r?.due ?? null;
}

async function setRelinkDue(orgId: string, due: Date | null) {
  const { orgInsightBuilds } = await import("@db/schema");
  if (due)
    await db
      .insert(orgInsightBuilds)
      .values({ orgId, relinkDueAt: due })
      .onConflictDoUpdate({
        target: orgInsightBuilds.orgId,
        // keep the first time it fell due, so the two-hour cap counts from there
        set: { relinkDueAt: sql`coalesce(${orgInsightBuilds.relinkDueAt}, ${due})` },
      });
  else {
    const { eq } = await import("drizzle-orm");
    await db
      .update(orgInsightBuilds)
      .set({ relinkDueAt: null })
      .where(eq(orgInsightBuilds.orgId, orgId));
  }
}

/** Organisations owed a full relink (put off during a build). */
export async function orgsWithRelinkDue(): Promise<string[]> {
  return rowsOf<{ id: string }>(
    await db.execute(
      sql`select org_id as id from org_insight_builds where relink_due_at is not null`,
    ),
  ).map((r) => r.id);
}

/**
 * Embed what is new, relink, and rebuild the organisation's concept index.
 *
 * New concepts (or labels) can change where any term resolves, which needs a
 * full relink and index rebuild — O(every term) of nearest-neighbour lookups.
 * While a build is still adding concepts (`settled: false`), that full pass is
 * put off and noted (org_insight_builds.relink_due_at); only the new terms are
 * linked. It runs once when the queues are empty, or after two hours, so a
 * build no longer repeats it on every tick. The links come out the same.
 */
export async function refreshMeaning(
  orgId: string,
  opts: { conceptsChanged?: boolean; settled?: boolean } = {},
) {
  const settled = opts.settled ?? true;
  const c = await embedConcepts(orgId);
  const t = await embedTerms(orgId);
  if (c.failed || t.failed) return { ok: false as const, concepts: c.embedded, terms: t.embedded };
  const { rebuildIndex } = await import("../candidates/concept-index.server");
  const changed = c.embedded > 0 || !!opts.conceptsChanged;
  const { full, due } = relinkPlan({ changed, due: await relinkDue(orgId), settled });
  if (full) {
    const { links } = await linkTerms(orgId);
    await rebuildIndex(orgId);
    await setRelinkDue(orgId, null);
    return { ok: true as const, concepts: c.embedded, terms: t.embedded, links, scope: "all" };
  }
  if (changed) await setRelinkDue(orgId, due);
  if (!t.keys.length)
    return {
      ok: true as const,
      concepts: c.embedded,
      terms: 0,
      links: 0,
      scope: changed ? ("deferred" as const) : ("none" as const),
    };
  const { links } = await linkTerms(orgId, t.keys);
  const ids = rowsOf<{ id: string }>(
    await db.execute(sql`
      select distinct candidate_id as id from candidate_terms
      where org_id = ${orgId}::uuid
        and term_norm = any(${`{${t.keys.map((x) => `"${x.replace(/["\\]/g, "\\$&")}"`).join(",")}}`}::text[])`),
  ).map((r) => r.id);
  if (ids.length) await rebuildIndex(orgId, ids);
  return {
    ok: true as const,
    concepts: c.embedded,
    terms: t.embedded,
    links,
    scope: changed ? ("new, full relink put off" as const) : ("new" as const),
  };
}
