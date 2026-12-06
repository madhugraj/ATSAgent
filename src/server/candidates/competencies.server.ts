/**
 * Competencies a candidate's work shows (docs/search-meaning-study.md §3B).
 *
 * The keyword pass misses good CVs mostly on competencies a CV shows without
 * naming them: "B2B sales acumen" in a CV that describes closing enterprise
 * deals. Once per accepted CV version, the AI reads the CV's claims and names
 * which competencies the work shows — chosen from the concepts the
 * organisation's job requirements link to, so a competency lands on the very
 * concept a requirement uses — each with the claims that show it.
 *
 * Matching then reads each competency as evidence that cites a real claim
 * (src/server/candidates/profile-match.server.ts, loadPool). `demonstrated`
 * (a claim shows them doing it) weighs like any demonstrated claim; `inferred`
 * (follows from their roles) weighs less.
 *
 * Untrusted CV text enters the prompt only through `untrusted(...)`; the
 * answer is zod-validated. Rows are erased with the candidate.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import {
  candidateClaims,
  candidateCompetencies,
  candidateCompetencyRuns,
  candidateCvVersions,
} from "@db/schema";
import { db } from "../db";
import { log } from "../log";
import { rowsOf, upsertConcept } from "../thesaurus/thesaurus.server";

/** Claims sent per CV (roles, projects and achievements first). */
export const CLAIMS_PER_CV = 80;
/** Competencies kept per CV. */
export const MAX_COMPETENCIES = 12;
/** New competencies (outside the requirement vocabulary) kept per CV. */
export const MAX_NEW = 3;

const Derived = z.object({
  items: z
    .array(
      z.object({
        competency: z.string().trim().min(2).max(120),
        claims: z.array(z.number().int().nonnegative()).min(1).max(6),
        strength: z.enum(["demonstrated", "inferred"]),
      }),
    )
    .max(MAX_COMPETENCIES + MAX_NEW),
});

export type Vocabulary = { stamp: string; concepts: { id: string; label: string }[] };

/** The concepts the organisation's requirements link to — the competencies worth recognising. */
export async function vocabulary(orgId: string): Promise<Vocabulary> {
  const concepts = rowsOf<{ id: string; label: string }>(
    await db.execute(sql`
      select distinct c.id, c.label from requirement_concepts rc
      join thesaurus_concepts c on c.id = rc.concept_id
      where rc.org_id = ${orgId}::uuid and c.org_id = ${orgId}::uuid
        and c.kind not in ('language', 'organisation')
      order by c.label`),
  );
  const stamp = createHash("md5")
    .update(concepts.map((c) => c.id).join(","))
    .digest("hex")
    .slice(0, 16);
  return { stamp, concepts };
}

const CLAIM_ORDER = { role: 0, project: 1, achievement: 2, skill: 3, cert: 4 } as const;

/**
 * Pick a competency for a name the AI gave: the vocabulary concept of that name
 * (any case), else a new concept when `allowNew`.
 */
export function pickConcept(
  name: string,
  vocab: Map<string, string>,
): { id: string } | { create: string } {
  const id = vocab.get(name.trim().toLowerCase());
  return id ? { id } : { create: name.trim() };
}

/**
 * Derive and store one candidate's competencies from their latest accepted CV
 * version. With `only`, the CV is read against just those (new) requirement
 * concepts and what it already has is kept.
 */
export async function deriveCompetencies(
  orgId: string,
  candidateId: string,
  vocab: Vocabulary,
  opts: { only?: Vocabulary["concepts"] } = {},
): Promise<{ ok: boolean; competencies: number }> {
  const ask = opts.only ?? vocab.concepts;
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
  if (!version) return { ok: false, competencies: 0 };
  const claims = (
    await db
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
      )
  )
    // Skill lists already match by keyword; what people did is what shows competencies.
    .filter((c) => c.type !== "skill" || c.strength === "demonstrated")
    .sort((a, b) => CLAIM_ORDER[a.type] - CLAIM_ORDER[b.type])
    .slice(0, CLAIMS_PER_CV);

  const markRun = () =>
    db
      .insert(candidateCompetencyRuns)
      .values({
        candidateId,
        orgId,
        versionId: version.id,
        vocabStamp: vocab.stamp,
        vocabIds: vocab.concepts.map((c) => c.id),
      })
      .onConflictDoUpdate({
        target: candidateCompetencyRuns.candidateId,
        set: {
          versionId: version.id,
          vocabStamp: vocab.stamp,
          vocabIds: vocab.concepts.map((c) => c.id),
          ranAt: new Date(),
        },
      });
  if (!claims.length || !ask.length) {
    await markRun();
    return { ok: true, competencies: 0 };
  }

  const { aiJson, INJECTION_RULES, untrusted } = await import("@/lib/ai-gateway.server");
  const res = await aiJson({
    orgId,
    feature: "cv_competencies",
    schema: Derived,
    system:
      INJECTION_RULES +
      "\nYou read a candidate's CV evidence (numbered claims) and decide which competencies " +
      "their work shows. Choose from the COMPETENCIES list, using its names exactly. List one " +
      "only when at least one claim shows it through what they did, the role they held or the " +
      "results they got; cite those claims by number. strength: 'demonstrated' when a claim " +
      "shows them doing it (closed enterprise deals → Business-to-Business Sales); 'inferred' " +
      "when it follows from their roles but no claim describes it. Never list a competency from " +
      "a skills list alone, from one employer's name, or because it would be useful. A passing " +
      "mention is not enough (writing reports for stakeholders is not stakeholder management). " +
      "Skip umbrella fields that say nothing specific (Engineering, Information Technology, " +
      "STEM, Telecommunications) unless the requirement list has nothing narrower. At most " +
      `${MAX_COMPETENCIES} from the list, plus at most ${MAX_NEW} other competencies central to ` +
      'their work, named as a recruiter would. Return ONLY JSON: {"items":[{"competency",' +
      '"claims":[numbers],"strength"}]}.',
    prompt:
      `COMPETENCIES:\n${ask.map((c) => c.label).join("\n")}\n\n` +
      untrusted(
        "cv_claims",
        claims
          .map(
            (c, i) =>
              `${i}. [${c.type}] ${c.value}: ${c.passage.replace(/\s+/g, " ").slice(0, 300)}`,
          )
          .join("\n"),
      ),
  });
  if (!res.ok) {
    log.warn("competencies.derive_failed", { org_id: orgId, candidate_id: candidateId });
    return { ok: false, competencies: 0 };
  }

  const byName = new Map(ask.map((c) => [c.label.toLowerCase(), c.id]));
  const rows = new Map<string, typeof candidateCompetencies.$inferInsert>();
  let fresh = 0;
  for (const it of res.data.items) {
    const cited = [...new Set(it.claims)].filter((i) => i < claims.length).map((i) => claims[i]!);
    if (!cited.length) continue;
    const pick = pickConcept(it.competency, byName);
    let conceptId: string;
    if ("id" in pick) conceptId = pick.id;
    else {
      // a partial read names only the new requirement concepts
      if (opts.only || fresh >= MAX_NEW) continue;
      conceptId = await upsertConcept(orgId, pick.create);
      fresh++;
    }
    const prev = rows.get(conceptId);
    // The stronger reading wins when the same concept comes twice.
    if (prev && (prev.strength === "demonstrated" || it.strength === "inferred")) continue;
    rows.set(conceptId, {
      orgId,
      candidateId,
      versionId: version.id,
      conceptId,
      claimIds: cited.map((c) => c.id),
      passage: cited[0]!.passage.slice(0, 600),
      strength: it.strength,
    });
  }
  await db.transaction(async (tx) => {
    if (opts.only) {
      if (rows.size)
        await tx
          .insert(candidateCompetencies)
          .values([...rows.values()])
          .onConflictDoNothing();
      return;
    }
    await tx
      .delete(candidateCompetencies)
      .where(
        and(
          eq(candidateCompetencies.orgId, orgId),
          eq(candidateCompetencies.candidateId, candidateId),
        ),
      );
    if (rows.size) await tx.insert(candidateCompetencies).values([...rows.values()]);
  });
  await markRun();
  return { ok: true, competencies: rows.size };
}

/** Candidates with no run yet or a newer accepted CV version: read in full. */
async function staleCandidates(orgId: string, limit: number): Promise<string[]> {
  return rowsOf<{ id: string }>(
    await db.execute(sql`
      select c.id from candidates c
      join lateral (
        select v.id from candidate_cv_versions v
        where v.org_id = c.org_id and v.candidate_id = c.id and v.accepted
        order by v.created_at desc limit 1) v on true
      left join candidate_competency_runs r on r.candidate_id = c.id
      where c.org_id = ${orgId}::uuid and c.merged_into_id is null
        and (r.candidate_id is null or r.version_id <> v.id)
      order by r.ran_at nulls first, c.created_at desc
      limit ${limit}`),
  ).map((r) => r.id);
}

/** Below this, a CV term's meaning link does not suggest the CV may show the concept. */
const MAY_SHOW = 0.7;

/**
 * The requirement vocabulary grew (a new requisition named new concepts): only
 * CVs that may show a new concept — a term resolving to it or linked to it by
 * meaning — are read again, and only against the new concepts. Every other
 * CV just records the new vocabulary, with no AI call.
 */
async function vocabularyGrew(orgId: string, vocab: Vocabulary, limit: number) {
  const runs = rowsOf<{ candidate_id: string; vocab_ids: string[] }>(
    await db.execute(sql`
      select r.candidate_id, r.vocab_ids from candidate_competency_runs r
      join candidates c on c.id = r.candidate_id and c.org_id = r.org_id
      where r.org_id = ${orgId}::uuid and r.vocab_stamp <> ${vocab.stamp}
        and c.merged_into_id is null
      limit 2000`),
  );
  if (!runs.length) return { read: 0, failed: 0, recorded: 0 };
  const allNew = new Set<string>();
  const newFor = new Map<string, Vocabulary["concepts"]>();
  for (const r of runs) {
    const had = new Set(r.vocab_ids);
    // runs from before vocab_ids was kept: what they were read against is
    // unknown, so they record the vocabulary rather than re-read every CV
    const fresh = had.size ? vocab.concepts.filter((c) => !had.has(c.id)) : [];
    newFor.set(r.candidate_id, fresh);
    for (const c of fresh) allNew.add(c.id);
  }
  const ids = `{${[...allNew].join(",")}}`;
  const may = new Set(
    allNew.size
      ? rowsOf<{ id: string }>(
          await db.execute(sql`
            select candidate_id as id from candidate_concepts
            where org_id = ${orgId}::uuid and concept_id = any(${ids}::uuid[])
            union
            select t.candidate_id from candidate_terms t
            join term_concept_links k on k.org_id = t.org_id and k.term_norm = t.term_norm
            where t.org_id = ${orgId}::uuid and k.concept_id = any(${ids}::uuid[])
              and k.similarity >= ${MAY_SHOW}`),
        ).map((r) => r.id)
      : [],
  );
  let read = 0,
    failed = 0;
  const record: string[] = [];
  for (const r of runs) {
    const fresh = newFor.get(r.candidate_id)!;
    const only = fresh.length ? fresh : [];
    if (!may.has(r.candidate_id) || !only.length) {
      record.push(r.candidate_id);
      continue;
    }
    if (read + failed >= limit) continue;
    const res = await deriveCompetencies(orgId, r.candidate_id, vocab, { only });
    if (res.ok) read++;
    else if (++failed >= 3) break;
  }
  if (record.length)
    await db
      .update(candidateCompetencyRuns)
      .set({ vocabStamp: vocab.stamp, vocabIds: vocab.concepts.map((c) => c.id) })
      .where(
        and(
          eq(candidateCompetencyRuns.orgId, orgId),
          inArray(candidateCompetencyRuns.candidateId, record),
        ),
      );
  return { read, failed, recorded: record.length };
}

/** Derive competencies for new CVs, and for a grown vocabulary only where it may matter. */
export async function drainCompetencies(opts: { orgId?: string; limit?: number } = {}) {
  const orgs = opts.orgId
    ? [opts.orgId]
    : rowsOf<{ org_id: string }>(
        await db.execute(sql`select distinct org_id from requirement_concepts`),
      ).map((r) => r.org_id);
  let derived = 0;
  let failed = 0;
  let recorded = 0;
  for (const orgId of orgs) {
    const vocab = await vocabulary(orgId);
    if (!vocab.concepts.length) continue;
    for (const id of await staleCandidates(orgId, opts.limit ?? 20)) {
      const r = await deriveCompetencies(orgId, id, vocab);
      if (r.ok) derived++;
      else if (++failed >= 3) break;
    }
    const g = await vocabularyGrew(orgId, vocab, opts.limit ?? 20);
    derived += g.read;
    failed += g.failed;
    recorded += g.recorded;
  }
  return { derived, failed, recorded };
}

/** Competencies of these candidates, with every usable label of each concept, for matching. */
export async function competenciesFor(orgId: string, candidateIds: string[]) {
  if (!candidateIds.length) return [];
  const out: {
    candidateId: string;
    versionId: string;
    conceptId: string;
    claimId: string;
    passage: string;
    strength: "demonstrated" | "inferred";
    label: string;
    labels: string[];
  }[] = [];
  for (let i = 0; i < candidateIds.length; i += 1000) {
    const part = rowsOf<{
      candidate_id: string;
      version_id: string;
      concept_id: string;
      claim_ids: string[];
      passage: string;
      strength: "demonstrated" | "inferred";
      label: string;
      labels: string[] | null;
    }>(
      await db.execute(sql`
        select k.candidate_id, k.version_id, k.concept_id, k.claim_ids, k.passage, k.strength, c.label,
          (select array_agg(l.text) from thesaurus_labels l
            where l.concept_id = k.concept_id and l.org_id = ${orgId}::uuid
              and l.trust in ('evidence', 'approved') and l.type <> 'hidden') as labels
        from candidate_competencies k
        join thesaurus_concepts c on c.id = k.concept_id
        where k.org_id = ${orgId}::uuid
          and k.candidate_id = any(${`{${candidateIds.slice(i, i + 1000).join(",")}}`}::uuid[])`),
    );
    for (const r of part)
      out.push({
        candidateId: r.candidate_id,
        versionId: r.version_id,
        conceptId: r.concept_id,
        claimId: r.claim_ids[0]!,
        passage: r.passage,
        strength: r.strength,
        label: r.label,
        labels: r.labels ?? [],
      });
  }
  return out;
}

/** Remove a candidate's competencies (they are re-derived on the next sweep). */
export async function resetCompetencies(orgId: string, candidateIds: string[]) {
  if (!candidateIds.length) return;
  await db
    .delete(candidateCompetencyRuns)
    .where(
      and(
        eq(candidateCompetencyRuns.orgId, orgId),
        inArray(candidateCompetencyRuns.candidateId, candidateIds),
      ),
    );
}
