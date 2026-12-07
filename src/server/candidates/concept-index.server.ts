/**
 * The concept index (docs/search-meaning-study.md §7): search and matching
 * read concepts, not words.
 *
 * Two layers:
 *  1. Terms — once per accepted CV version, what each claim shows. Skill and
 *     cert claims keep the name the parser gave; for roles, projects,
 *     achievements and skill names the thesaurus does not know, the AI names
 *     the skills, tools, methods, domains and qualifications the claim shows.
 *  2. Concepts — terms resolved to thesaurus concepts through the labels
 *     (abbreviations as written, other labels by normalised form), plus the
 *     candidate's competencies. Rebuilt without AI whenever the thesaurus
 *     changes, so a new synonym reaches every CV at once.
 *
 * Untrusted CV text enters the prompt only through `untrusted(...)`; the
 * answer is zod-validated. Rows are erased with the candidate.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { normTerm } from "@/lib/term-norm";
import {
  candidateClaims,
  candidateCvVersions,
  candidateTermRuns,
  candidateTerms,
} from "@db/schema";
import { db } from "../db";
import { log } from "../log";
import { MEANING } from "../thesaurus/meaning.server";
import { rowsOf } from "../thesaurus/thesaurus.server";

/** Claims sent to the AI per CV. */
export const AI_CLAIMS_PER_CV = 100;
/** Terms kept per claim. */
export const TERMS_PER_CLAIM = 8;

type Strength = "demonstrated" | "listed" | "inferred";

const Named = z.object({
  items: z
    .array(
      z.object({
        claim: z.number().int().nonnegative(),
        terms: z.array(z.string().trim().min(1).max(80)).max(TERMS_PER_CLAIM),
      }),
    )
    .max(AI_CLAIMS_PER_CV),
});

const STRENGTH_RANK: Record<Strength, number> = { demonstrated: 3, listed: 2, inferred: 1 };

/** Keep one row per term (strongest), dropping blanks. */
export function dedupeTerms<T extends { termNorm: string; strength: Strength }>(rows: T[]): T[] {
  const best = new Map<string, T>();
  for (const r of rows) {
    if (r.termNorm.length < 2) continue;
    const prev = best.get(r.termNorm);
    if (!prev || STRENGTH_RANK[r.strength] > STRENGTH_RANK[prev.strength]) best.set(r.termNorm, r);
  }
  return [...best.values()];
}

/**
 * A label resolves a term when it is trusted, or when it is the concept's own
 * name (a preferred label is the concept, checked or not) — never when blocked
 * or hidden.
 */
const USABLE_LABEL = sql.raw(
  "(trust in ('evidence', 'approved') or (type = 'preferred' and trust <> 'blocked')) and type <> 'hidden'",
);
const USABLE_L = sql.raw(
  "(l.trust in ('evidence', 'approved') or (l.type = 'preferred' and l.trust <> 'blocked')) and l.type <> 'hidden'",
);

/** A platform label the organisation blocked for itself is not used. */
const notBlocked = (orgId: string) => sql`not exists (
  select 1 from thesaurus_labels b
  where b.org_id = ${orgId}::uuid and b.concept_id = l.concept_id
    and b.text_norm = l.text_norm and b.trust = 'blocked')`;

/**
 * Sense by sector (docs/org-glossary-plan.md §13): an abbreviation two
 * concepts share (SOC — security operations centre, system on chip) counts
 * for a concept of a sector only when the same CV shows another concept of
 * that sector by a word that is not itself shared. A security CV keeps SOC
 * as the operations centre; a chip designer's SOC stays a chip.
 */
function senseBySector(orgId: string, onlyD: ReturnType<typeof sql>) {
  // Shared by spelling, any case: SOC (security) and SoC (chip) are one word in a CV.
  return sql`
    with shared as (
      select l.text_norm as n from thesaurus_labels l
      join thesaurus_concepts c on c.id = l.concept_id
        and (c.org_id = ${orgId}::uuid or c.org_id is null)
      where l.case_sensitive and (l.org_id = ${orgId}::uuid or l.org_id is null)
        and l.trust <> 'blocked'
      group by l.text_norm having count(distinct l.concept_id) > 1)
    delete from candidate_concepts cc
    using thesaurus_concepts c
    where cc.org_id = ${orgId}::uuid ${onlyD}
      and c.id = cc.concept_id and c.sector is not null
      and cc.source in ('claim', 'ai', 'label')
      and lower(cc.term) in (select n from shared)
      and not exists (
        select 1 from candidate_concepts o
        join thesaurus_concepts oc on oc.id = o.concept_id and oc.sector = c.sector
        where o.org_id = cc.org_id and o.candidate_id = cc.candidate_id
          and o.concept_id <> cc.concept_id and lower(o.term) not in (select n from shared))`;
}

/** Normalised forms the thesaurus can resolve (any usable label of the org or platform). */
async function knownNorms(orgId: string, norms: string[]): Promise<Set<string>> {
  if (!norms.length) return new Set();
  const rows = rowsOf<{ n: string }>(
    await db.execute(sql`
      select distinct text_norm as n from thesaurus_labels
      where (org_id = ${orgId}::uuid or org_id is null)
        and ${USABLE_LABEL}
        and text_norm = any(${`{${norms.map((n) => `"${n.replace(/["\\]/g, "\\$&")}"`).join(",")}}`}::text[])`),
  );
  return new Set(rows.map((r) => r.n));
}

/** Name and store one candidate's terms from their latest accepted CV version. */
export async function readTerms(
  orgId: string,
  candidateId: string,
): Promise<{ ok: boolean; terms: number }> {
  const [version] = await db
    .select({ id: candidateCvVersions.id })
    .from(candidateCvVersions)
    .where(
      and(
        eq(candidateCvVersions.orgId, orgId),
        eq(candidateCvVersions.candidateId, candidateId),
        eq(candidateCvVersions.accepted, true),
      ),
    )
    .orderBy(desc(candidateCvVersions.createdAt))
    .limit(1);
  if (!version) return { ok: false, terms: 0 };
  const claims = await db
    .select({
      id: candidateClaims.id,
      type: candidateClaims.claimType,
      value: candidateClaims.normalisedValue,
      passage: candidateClaims.passage,
      strength: candidateClaims.evidenceStrength,
    })
    .from(candidateClaims)
    .where(
      and(
        eq(candidateClaims.orgId, orgId),
        eq(candidateClaims.candidateId, candidateId),
        eq(candidateClaims.versionId, version.id),
      ),
    );

  const rows: (typeof candidateTerms.$inferInsert & { termNorm: string; strength: Strength })[] =
    [];
  const named = claims.filter((c) => c.type === "skill" || c.type === "cert");
  const known = await knownNorms(orgId, [...new Set(named.map((c) => normTerm(c.value)))]);
  for (const c of named)
    rows.push({
      orgId,
      candidateId,
      versionId: version.id,
      claimId: c.id,
      term: c.value.trim(),
      termNorm: normTerm(c.value),
      strength: c.strength,
      source: "claim",
    });

  // What people did, and skill names the thesaurus cannot place, go to the AI.
  const toRead = claims
    .filter((c) => !(c.type === "skill" || c.type === "cert") || !known.has(normTerm(c.value)))
    .slice(0, AI_CLAIMS_PER_CV);
  if (toRead.length) {
    const { aiJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
    const res = await aiJson({
      orgId,
      feature: "cv_terms",
      schema: Named,
      system:
        INJECTION_RULES +
        "\nYou index a candidate's CV evidence (numbered claims) for search. For each claim, " +
        "name the skills, tools, technologies, methods, domains and qualifications it shows, " +
        "the way a recruiter would search for them: the specific name as written (vRAN, " +
        "SAP S/4HANA) and, when it is a variant or abbreviation, also its standard full name " +
        "(Radio Access Network). Name a degree with its level and field (Bachelor's degree, " +
        "Electrical Engineering) and a spoken language by its English name (English, German). " +
        "Never name employers, schools, places, job titles alone, or generic words (team, " +
        `project, work). At most ${TERMS_PER_CLAIM} terms per claim; skip claims that show ` +
        'none. Return ONLY JSON: {"items":[{"claim":number,"terms":[string]}]}.',
      prompt: untrusted(
        "cv_claims",
        toRead
          .map(
            (c, i) =>
              `${i}. [${c.type}] ${c.value}: ${c.passage.replace(/\s+/g, " ").slice(0, 300)}`,
          )
          .join("\n"),
      ),
    });
    if (!res.ok) {
      log.warn("concept_index.terms_failed", { org_id: orgId, candidate_id: candidateId });
      return { ok: false, terms: 0 };
    }
    for (const it of res.data.items) {
      const c = toRead[it.claim];
      if (!c) continue;
      // A term read from what they did is demonstrated; from a listed skill, as listed.
      const strength: Strength =
        c.type === "skill" || c.type === "cert"
          ? c.strength
          : c.strength === "inferred"
            ? "inferred"
            : "demonstrated";
      for (const term of it.terms)
        rows.push({
          orgId,
          candidateId,
          versionId: version.id,
          claimId: c.id,
          term,
          termNorm: normTerm(term),
          strength,
          source: "ai",
        });
    }
  }

  const keep = dedupeTerms(rows);
  await db.transaction(async (tx) => {
    await tx
      .delete(candidateTerms)
      .where(and(eq(candidateTerms.orgId, orgId), eq(candidateTerms.candidateId, candidateId)));
    for (let i = 0; i < keep.length; i += 500)
      await tx.insert(candidateTerms).values(keep.slice(i, i + 500));
    await tx
      .insert(candidateTermRuns)
      .values({ candidateId, orgId, versionId: version.id })
      .onConflictDoUpdate({
        target: candidateTermRuns.candidateId,
        set: { versionId: version.id, ranAt: new Date() },
      });
  });
  await rebuildIndex(orgId, [candidateId]);
  return { ok: true, terms: keep.length };
}

/**
 * Resolve terms (and competencies) to concepts. No AI: run after every
 * thesaurus change. `candidateIds` limits the rebuild; omitted, the whole org.
 */
export async function rebuildIndex(orgId: string, candidateIds?: string[]) {
  const only = candidateIds
    ? sql`and t.candidate_id = any(${`{${candidateIds.join(",")}}`}::uuid[])`
    : sql``;
  const onlyK = candidateIds
    ? sql`and k.candidate_id = any(${`{${candidateIds.join(",")}}`}::uuid[])`
    : sql``;
  const onlyD = candidateIds
    ? sql`and candidate_id = any(${`{${candidateIds.join(",")}}`}::uuid[])`
    : sql``;
  await db.transaction(async (tx) => {
    await tx.execute(sql`delete from candidate_concepts where org_id = ${orgId}::uuid ${onlyD}`);
    await tx.execute(sql`
      insert into candidate_concepts
        (org_id, candidate_id, concept_id, claim_id, version_id, term, strength, source)
      select distinct on (x.candidate_id, x.concept_id)
        ${orgId}::uuid, x.candidate_id, x.concept_id, x.claim_id, x.version_id, x.term, x.strength, x.source
      from (
        select t.candidate_id, l.concept_id, t.claim_id, t.version_id, t.term, t.strength, t.source,
          case t.strength when 'demonstrated' then 3 when 'listed' then 2 else 1 end as rank
        from candidate_terms t
        join thesaurus_labels l
          on l.text_norm = t.term_norm
          and (l.org_id = ${orgId}::uuid or l.org_id is null)
          and ${USABLE_L}
          and ${notBlocked(orgId)}
          and (not l.case_sensitive or l.text = t.term)
        join thesaurus_concepts c on c.id = l.concept_id
          and (c.org_id = ${orgId}::uuid or c.org_id is null)
          and c.kind <> 'organisation'
        where t.org_id = ${orgId}::uuid ${only}
        union all
        -- Meaning: the term's nearest concept by embedding, above the bar (no label spells it).
        select t.candidate_id, m.concept_id, t.claim_id, t.version_id, t.term, t.strength, 'meaning',
          case t.strength when 'demonstrated' then 3 when 'listed' then 2 else 1 end
        from candidate_terms t
        join term_concept_links m on m.org_id = t.org_id and m.term_norm = t.term_norm
          and m.similarity >= ${MEANING.bar}
        where t.org_id = ${orgId}::uuid ${only}
        union all
        select k.candidate_id, k.concept_id, k.claim_ids[1], k.version_id, c.label, k.strength,
          'competency', case k.strength when 'demonstrated' then 2 else 0 end
        from candidate_competencies k
        join thesaurus_concepts c on c.id = k.concept_id
        where k.org_id = ${orgId}::uuid ${onlyK}
      ) x
      order by x.candidate_id, x.concept_id, x.rank desc,
        (x.source = 'competency'), (x.source = 'meaning')`);
    const hits = await labelHits(orgId, candidateIds);
    for (let i = 0; i < hits.length; i += 2000) {
      const part = hits.slice(i, i + 2000);
      await tx.execute(sql`
        insert into candidate_concepts
          (org_id, candidate_id, concept_id, claim_id, version_id, term, strength, source)
        values ${sql.join(
          part.map(
            (h) =>
              sql`(${orgId}::uuid, ${h.candidateId}::uuid, ${h.conceptId}::uuid, ${h.claimId}::uuid, ${h.versionId}::uuid, ${h.term}, ${h.strength}, 'label')`,
          ),
          sql`, `,
        )}
        on conflict (candidate_id, concept_id) do nothing`);
    }
    await tx.execute(senseBySector(orgId, onlyD));
  });
  // Facts (years per field, degree, shifts) read the same CVs and labels; no AI.
  const { buildFacts } = await import("./cv-facts.server");
  await buildFacts(orgId, candidateIds);
}

/** Words of a text as label-comparable tokens (keeps C++, CI/CD, Node.js whole). */
export function labelTokens(text: string): string[] {
  return (
    text
      .normalize("NFD")
      .replace(/\p{M}+/gu, "")
      .match(/[\p{L}\p{N}][\p{L}\p{N}+#./&-]*/gu) ?? []
  ).map((t) => t.replace(/[./&-]+$/, ""));
}

/** Concepts whose label appears as a whole phrase in a text (the given labels only). */
export function labelMatcher(
  labels: { concept_id: string; text: string; case_sensitive: boolean }[],
): (text: string) => Set<string> {
  const ci = new Map<string, Set<string>>();
  const cs = new Map<string, Set<string>>();
  let maxN = 1;
  for (const l of labels) {
    const toks = labelTokens(l.text);
    if (!toks.length) continue;
    maxN = Math.max(maxN, toks.length);
    const map = l.case_sensitive ? cs : ci;
    const key = l.case_sensitive ? toks.join(" ") : toks.join(" ").toLowerCase();
    const set = map.get(key) ?? new Set<string>();
    set.add(l.concept_id);
    map.set(key, set);
  }
  maxN = Math.min(maxN, 6);
  return (text) => {
    const out = new Set<string>();
    const whole = labelTokens(text);
    const parts = whole.flatMap((t) => t.split(/[/&]+/).filter(Boolean));
    for (const toks of parts.length === whole.length ? [whole] : [whole, parts]) {
      const lower = toks.map((t) => t.toLowerCase());
      for (let i = 0; i < toks.length; i++)
        for (let n = 1; n <= maxN && i + n <= toks.length; n++) {
          for (const id of cs.get(toks.slice(i, i + n).join(" ")) ?? []) out.add(id);
          for (const id of ci.get(lower.slice(i, i + n).join(" ")) ?? []) out.add(id);
        }
    }
    return out;
  };
}

/**
 * Any usable concept's own label found as a whole phrase in a claim of the
 * latest accepted CV — what words would find, without AI. Every concept, not
 * only those a requirement names, so the search box reads the index alone. Case-sensitive labels
 * (abbreviations) match their exact case only. One hash lookup per word
 * sequence, so the whole tenant takes seconds.
 */
export async function labelHits(orgId: string, candidateIds?: string[]) {
  const labels = rowsOf<{ concept_id: string; text: string; case_sensitive: boolean }>(
    await db.execute(sql`
      select distinct l.concept_id, l.text, l.case_sensitive
      from thesaurus_labels l
      join thesaurus_concepts c on c.id = l.concept_id and c.kind not in ('organisation', 'language')
        and (c.org_id = ${orgId}::uuid or c.org_id is null)
      where (l.org_id = ${orgId}::uuid or l.org_id is null) and ${USABLE_L}
        and ${notBlocked(orgId)}
        and length(l.text) >= 2`),
  );
  const ci = new Map<string, Set<string>>();
  const cs = new Map<string, Set<string>>();
  let maxN = 1;
  for (const l of labels) {
    const toks = labelTokens(l.text);
    if (!toks.length) continue;
    maxN = Math.max(maxN, toks.length);
    const map = l.case_sensitive ? cs : ci;
    const key = l.case_sensitive ? toks.join(" ") : toks.join(" ").toLowerCase();
    const set = map.get(key) ?? new Set<string>();
    set.add(l.concept_id);
    map.set(key, set);
  }
  maxN = Math.min(maxN, 6);
  if (!ci.size && !cs.size) return [];
  const only = candidateIds
    ? sql`and c.candidate_id = any(${`{${candidateIds.join(",")}}`}::uuid[])`
    : sql``;
  const claims = rowsOf<{
    id: string;
    candidate_id: string;
    version_id: string;
    text: string;
    strength: Strength;
  }>(
    await db.execute(sql`
      select c.id, c.candidate_id, c.version_id, c.normalised_value || ' ' || c.passage as text,
        c.evidence_strength as strength
      from candidate_claims c
      join lateral (
        select v.id from candidate_cv_versions v
        where v.org_id = c.org_id and v.candidate_id = c.candidate_id and v.accepted
        order by v.created_at desc limit 1) v on v.id = c.version_id
      where c.org_id = ${orgId}::uuid ${only}`),
  );
  const best = new Map<
    string,
    {
      candidateId: string;
      conceptId: string;
      claimId: string | null;
      versionId: string;
      term: string;
      strength: Strength;
    }
  >();
  // The CV text and skills list, outside any claim: listed, nothing to cite.
  const texts = rowsOf<{ candidate_id: string; version_id: string; text: string }>(
    await db.execute(sql`
      select c.id as candidate_id, v.id as version_id,
        left(coalesce(c.resume_text, ''), 30000) || ' ' || array_to_string(coalesce(c.skills, '{}'), ' · ') as text
      from candidates c
      join lateral (
        select v.id from candidate_cv_versions v
        where v.org_id = c.org_id and v.candidate_id = c.id and v.accepted
        order by v.created_at desc limit 1) v on true
      where c.org_id = ${orgId}::uuid and c.merged_into_id is null
        ${candidateIds ? sql`and c.id = any(${`{${candidateIds.join(",")}}`}::uuid[])` : sql``}`),
  );
  const all: {
    id: string | null;
    candidate_id: string;
    version_id: string;
    text: string;
    strength: Strength;
  }[] = [...claims, ...texts.map((t) => ({ ...t, id: null, strength: "listed" as Strength }))];
  for (const cl of all) {
    const whole = labelTokens(cl.text);
    // Also the parts of joined words ("Agile/Scrum" → Agile, Scrum); CI/CD still matches whole.
    const parts = whole.flatMap((t) => t.split(/[/&]+/).filter(Boolean));
    for (const toks of parts.length === whole.length ? [whole] : [whole, parts]) {
      const lower = toks.map((t) => t.toLowerCase());
      for (let i = 0; i < toks.length; i++) {
        for (let n = 1; n <= maxN && i + n <= toks.length; n++) {
          const exact = toks.slice(i, i + n).join(" ");
          const found = [
            ...(cs.get(exact) ?? []),
            ...(ci.get(lower.slice(i, i + n).join(" ")) ?? []),
          ];
          for (const conceptId of found) {
            const k = `${cl.candidate_id}|${conceptId}`;
            const prev = best.get(k);
            if (prev && STRENGTH_RANK[prev.strength] >= STRENGTH_RANK[cl.strength]) continue;
            best.set(k, {
              candidateId: cl.candidate_id,
              conceptId,
              claimId: cl.id,
              versionId: cl.version_id,
              term: exact.slice(0, 200),
              strength: cl.strength,
            });
          }
        }
      }
    }
  }
  return [...best.values()];
}

/** Candidates whose terms are missing or from an older CV version. */
async function staleCandidates(orgId: string, limit: number): Promise<string[]> {
  return rowsOf<{ id: string }>(
    await db.execute(sql`
      select c.id from candidates c
      join lateral (
        select v.id from candidate_cv_versions v
        where v.org_id = c.org_id and v.candidate_id = c.id and v.accepted
        order by v.created_at desc limit 1) v on true
      left join candidate_term_runs r on r.candidate_id = c.id
      where c.org_id = ${orgId}::uuid and c.merged_into_id is null
        and (r.candidate_id is null or r.version_id <> v.id)
      order by r.ran_at nulls first, c.created_at desc
      limit ${limit}`),
  ).map((r) => r.id);
}

/** Read terms for up to `limit` stale candidates per organisation. */
export async function drainConceptIndex(opts: { orgId?: string; limit?: number } = {}) {
  const orgs = opts.orgId
    ? [opts.orgId]
    : rowsOf<{ org_id: string }>(
        await db.execute(sql`select distinct org_id from candidate_cv_versions where accepted`),
      ).map((r) => r.org_id);
  let read = 0;
  let failed = 0;
  const orgsRead: string[] = [];
  for (const orgId of orgs) {
    let fresh = 0;
    for (const id of await staleCandidates(orgId, opts.limit ?? 20)) {
      const r = await readTerms(orgId, id);
      if (r.ok) {
        read++;
        fresh++;
      } else if (++failed >= 3) break;
    }
    if (fresh) orgsRead.push(orgId);
  }
  // Meaning links for the new terms run once per insight run (src/server/insights.server.ts).
  return { read, failed, orgs: orgsRead };
}

/** Index rows for these candidates, for matching. */
export async function conceptsFor(orgId: string, candidateIds: string[]) {
  const out: {
    candidateId: string;
    conceptId: string;
    claimId: string | null;
    versionId: string;
    term: string;
    strength: Strength;
    source: "claim" | "ai" | "competency" | "meaning" | "label";
  }[] = [];
  for (let i = 0; i < candidateIds.length; i += 1000) {
    const part = rowsOf<{
      candidate_id: string;
      concept_id: string;
      claim_id: string | null;
      version_id: string;
      term: string;
      strength: Strength;
      source: "claim" | "ai" | "competency" | "meaning" | "label";
    }>(
      await db.execute(sql`
        select candidate_id, concept_id, claim_id, version_id, term, strength, source
        from candidate_concepts
        where org_id = ${orgId}::uuid
          and candidate_id = any(${`{${candidateIds.slice(i, i + 1000).join(",")}}`}::uuid[])`),
    );
    for (const r of part)
      out.push({
        candidateId: r.candidate_id,
        conceptId: r.concept_id,
        claimId: r.claim_id,
        versionId: r.version_id,
        term: r.term,
        strength: r.strength,
        source: r.source,
      });
  }
  return out;
}
