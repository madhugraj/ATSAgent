/**
 * How many people in the pool meet each requirement a requisition states —
 * for the Talent Brain's skill graph, whose demand nodes are requirement
 * sentences ("Hungarian and English communication skills") that no CV skill
 * list spells word for word.
 *
 * 1. The matching engine's requirement verdicts: candidates the review judged
 *    to meet it (every reviewed role, with or without the concept index).
 * 2. Otherwise the concept index: candidates whose CVs show at least half the
 *    concepts the requirement links to (requirements list examples).
 *
 * Keyed by the requirement's slug (src/lib/ontology.server.ts slugify). No AI.
 * Every query carries the organisation predicate.
 */
import { sql } from "drizzle-orm";

import { slugify } from "@/lib/ontology.server";
import { db } from "../db";
import { rowsOf } from "../thesaurus/thesaurus.server";

export async function requirementSupply(orgId: string): Promise<Record<string, number>> {
  const [verdicts, concepts] = await Promise.all([
    db.execute(sql`
      select q->>'requirement' as requirement,
        count(distinct p.candidate_id) filter (where q->>'verdict' = 'met')::int as n
      from profile_match_scores p,
        jsonb_array_elements(case when jsonb_typeof(p.requirements) = 'array'
          then p.requirements else '[]'::jsonb end) q
      where p.org_id = ${orgId}::uuid and coalesce(q->>'requirement', '') <> ''
      group by 1`),
    db.execute(sql`
      with req as (
        select requirement, array_agg(distinct concept_id) as cs
        from requirement_concepts where org_id = ${orgId}::uuid group by requirement)
      select r.requirement, (
        select count(*) from (
          select cc.candidate_id from candidate_concepts cc
          where cc.org_id = ${orgId}::uuid and cc.concept_id = any(r.cs)
          group by cc.candidate_id
          having count(distinct cc.concept_id) * 2 >= cardinality(r.cs)) x)::int as n
      from req r`),
  ]);
  const out: Record<string, number> = {};
  for (const r of rowsOf<{ requirement: string; n: number }>(concepts)) {
    const k = slugify(r.requirement);
    if (k) out[k] = r.n;
  }
  // a review's verdict is the stronger evidence where it exists
  for (const r of rowsOf<{ requirement: string; n: number }>(verdicts)) {
    const k = slugify(r.requirement);
    if (k) out[k] = r.n;
  }
  return out;
}
