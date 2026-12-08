/**
 * Offline insight building. Intake runs at once (CV parsing, claims, ranking
 * people wait on); building insights runs only in the offline window
 * (src/server/insight-window.ts), or for one organisation after an
 * administrator's "Rebuild now", and only on new input:
 *
 * - the thesaurus reads only CVs and requisitions it has not read, and groups
 *   only spellings it has not judged;
 * - CV terms are read once per CV version; competencies in full only for a
 *   new CV, and for a grown requirement vocabulary only where a CV may show
 *   the new concept;
 * - meaning links: only new terms, unless concepts changed;
 * - the organisation ontology is rebuilt only when the stamp of its inputs
 *   changed, and stored — page views read the stored copy.
 *
 * Every query carries the organisation predicate.
 */
import { and, eq, gte, isNotNull, sql } from "drizzle-orm";

import { orgInsightBuilds } from "@db/schema";
import { db } from "./db";
import { windowOpen } from "./insight-window";
import { log } from "./log";
import { rowsOf } from "./thesaurus/thesaurus.server";
import type { OrgOntology } from "../lib/org-ontology";

/** A "Rebuild now" request stays open this long at most. */
const REQUEST_TTL_MS = 6 * 3600_000;

/** Organisations whose administrator asked to rebuild now. */
export async function requestedOrgs(): Promise<string[]> {
  return (
    await db
      .select({ orgId: orgInsightBuilds.orgId })
      .from(orgInsightBuilds)
      .where(
        and(
          isNotNull(orgInsightBuilds.requestedAt),
          gte(orgInsightBuilds.requestedAt, new Date(Date.now() - REQUEST_TTL_MS)),
        ),
      )
  ).map((r) => r.orgId);
}

export async function requestRebuild(orgId: string, userId: string) {
  await db
    .insert(orgInsightBuilds)
    .values({ orgId, requestedAt: new Date(), requestedBy: userId })
    .onConflictDoUpdate({
      target: orgInsightBuilds.orgId,
      set: { requestedAt: new Date(), requestedBy: userId },
    });
}

async function clearRequest(orgId: string) {
  await db
    .update(orgInsightBuilds)
    .set({ requestedAt: null })
    .where(eq(orgInsightBuilds.orgId, orgId));
}

/** When the stored ontology was built, and whether a rebuild is pending. */
export async function buildStatus(orgId: string) {
  const [r] = await db
    .select({ builtAt: orgInsightBuilds.builtAt, requestedAt: orgInsightBuilds.requestedAt })
    .from(orgInsightBuilds)
    .where(eq(orgInsightBuilds.orgId, orgId));
  return {
    builtAt: r?.builtAt?.toISOString() ?? null,
    pending: !!r?.requestedAt && r.requestedAt.getTime() > Date.now() - REQUEST_TTL_MS,
  };
}

/* ------------------------------------------------------------ ontology */

const mode = async () => {
  const { INDEX_SEARCH } = await import("./thesaurus/thesaurus.server");
  return INDEX_SEARCH.on ? "concepts" : "words";
};

/**
 * A cheap fingerprint of everything the ontology is built from: CVs,
 * requisitions, concept links, confirmed roles, strong matches, the month
 * (the timeline moves) and the build mode. Equal stamp → nothing to rebuild.
 */
export async function ontologyStamp(orgId: string): Promise<string> {
  const [r] = rowsOf<Record<string, string | number | null>>(
    await db.execute(sql`
      select
        (select count(*) || '/' || coalesce(max(created_at)::text, '') from candidate_cv_versions
          where org_id = ${orgId}::uuid and accepted) as cvs,
        (select count(*) || '/' || coalesce(max(created_at)::text, '') from requisitions
          where org_id = ${orgId}::uuid) as reqs,
        (select count(*) from requirement_concepts where org_id = ${orgId}::uuid) as rc,
        (select count(*) from candidate_concepts where org_id = ${orgId}::uuid) as cc,
        (select count(*) from thesaurus_concepts where org_id = ${orgId}::uuid) as tc,
        (select count(*) from concept_vectors where org_id = ${orgId}::uuid) as cv,
        (select count(*) from master_items
          where org_id = ${orgId}::uuid and kind = 'role_title' and active) as roles,
        (select count(*) from profile_match_scores
          where org_id = ${orgId}::uuid and overall_score >= 70) as strong`),
  );
  return [await mode(), new Date().toISOString().slice(0, 7), ...Object.values(r ?? {})].join("|");
}

/** The stored ontology, when it was built in the current mode. */
export async function storedOntology(orgId: string): Promise<OrgOntology | null> {
  const [r] = await db
    .select({ ontology: orgInsightBuilds.ontology, stamp: orgInsightBuilds.ontologyStamp })
    .from(orgInsightBuilds)
    .where(eq(orgInsightBuilds.orgId, orgId));
  if (!r?.ontology || !r.stamp?.startsWith(`${await mode()}|`)) return null;
  return r.ontology as OrgOntology;
}

/** Build and store now (first view, a person's confirmation, the offline run). */
export async function buildOntologyNow(orgId: string, stamp?: string): Promise<OrgOntology> {
  const { buildOntologyFresh } = await import("./org-ontology.server");
  const s = stamp ?? (await ontologyStamp(orgId));
  const ontology = await buildOntologyFresh(orgId);
  await db
    .insert(orgInsightBuilds)
    .values({ orgId, ontology, ontologyStamp: s, builtAt: new Date() })
    .onConflictDoUpdate({
      target: orgInsightBuilds.orgId,
      set: { ontology, ontologyStamp: s, builtAt: new Date() },
    });
  return ontology;
}

/** Rebuild the stored ontology only when its inputs changed. */
export async function refreshOntology(orgId: string): Promise<boolean> {
  const stamp = await ontologyStamp(orgId);
  const [r] = await db
    .select({ stamp: orgInsightBuilds.ontologyStamp })
    .from(orgInsightBuilds)
    .where(eq(orgInsightBuilds.orgId, orgId));
  if (r?.stamp === stamp) return false;
  await buildOntologyNow(orgId, stamp);
  return true;
}

/* ------------------------------------------------------------- the run */

/**
 * One tick of insight building: everything in the offline window, else only
 * organisations that asked to rebuild now. Bounded per tick; never throws.
 */
export async function drainInsights() {
  try {
    const open = windowOpen();
    const scopes: (string | undefined)[] = open ? [undefined] : await requestedOrgs();
    if (!scopes.length) return { skipped: "outside the offline window" as const };
    const { drainThesaurus } = await import("./thesaurus/thesaurus.server");
    const { drainCompetencies } = await import("./candidates/competencies.server");
    const { drainConceptIndex } = await import("./candidates/concept-index.server");
    const { refreshMeaning, orgsWithRelinkDue } = await import("./thesaurus/meaning.server");
    const out = [];
    for (const orgId of scopes) {
      const scope = orgId ? { orgId } : {};
      const [thesaurus, competencies, conceptIndex] = await Promise.all([
        drainThesaurus({ ...scope, limit: 300 }),
        drainCompetencies({ ...scope, limit: 20 }).catch(() => ({
          derived: 0,
          failed: 1,
          recorded: 0,
        })),
        drainConceptIndex({ ...scope, limit: 20 }).catch(() => ({
          read: 0,
          failed: 1,
          orgs: [] as string[],
        })),
      ]);
      // Queues empty this tick: nothing more is coming in, so a full relink put off
      // during the build runs now (src/server/thesaurus/meaning.server.ts).
      const idle =
        !("cvs" in thesaurus) ||
        (!thesaurus.cvs &&
          !thesaurus.jds &&
          !thesaurus.skills &&
          !thesaurus.linkedRequisitions &&
          !("adopted" in thesaurus && thesaurus.adopted));
      const settled = idle && !competencies.derived && !conceptIndex.read;
      // meaning links once per organisation per tick, only for what is new
      const conceptOrgs = "conceptOrgs" in thesaurus ? thesaurus.conceptOrgs : [];
      const owed = settled ? (await orgsWithRelinkDue()).filter((o) => !orgId || o === orgId) : [];
      for (const org of new Set([...conceptOrgs, ...conceptIndex.orgs, ...owed]))
        await refreshMeaning(org, { conceptsChanged: conceptOrgs.includes(org), settled }).catch(
          () => null,
        );
      // the stored ontology, for every organisation whose inputs changed
      const orgs = orgId
        ? [orgId]
        : rowsOf<{ id: string }>(
            await db.execute(sql`select distinct org_id as id from requisitions`),
          ).map((r) => r.id);
      let ontologies = 0;
      for (const org of orgs) if (await refreshOntology(org).catch(() => false)) ontologies++;

      if (orgId && settled) await clearRequest(orgId);
      out.push({ orgId: orgId ?? "all", thesaurus, competencies, conceptIndex, ontologies });
    }
    return { open, runs: out };
  } catch (e) {
    log.warn("insights.drain_failed", { error: e as Error });
    return { error: 1 };
  }
}
