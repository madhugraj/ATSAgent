/**
 * Loads an organisation's ontology inputs (industry, requisitions of the last
 * 18 months, candidate pool, confirmed role titles) and builds it with the
 * pure engine in src/lib/org-ontology.ts. Shared by the page server functions
 * and the agent tools. Every query is scoped to the organisation.
 */
import { and, eq, gte, sql } from "drizzle-orm";

import { db } from "./db";
import {
  applications,
  candidates,
  masterItems,
  matchScores,
  organizations,
  profileMatchScores,
  requisitions,
} from "@db/schema";
import { ONTOLOGY_MONTHS, buildOrgOntology, type OrgOntology } from "../lib/org-ontology";
import { loadConceptInputs } from "./ontology/concept-ontology.server";
import { INDEX_SEARCH } from "./thesaurus/thesaurus.server";

/**
 * The organisation ontology as last built (org_insight_builds). It is built
 * offline when new CVs or requisitions change its inputs
 * (src/server/insights.server.ts), never per page view; the first view of an
 * organisation that has none builds it once.
 */
export async function loadOntology(orgId: string): Promise<OrgOntology> {
  const { storedOntology, buildOntologyNow } = await import("./insights.server");
  return (await storedOntology(orgId)) ?? (await buildOntologyNow(orgId));
}

/** Build the ontology from its inputs now (the offline run and first view). */
export async function buildOntologyFresh(orgId: string): Promise<OrgOntology> {
  const since = new Date();
  since.setUTCMonth(since.getUTCMonth() - ONTOLOGY_MONTHS);
  const [org, reqs, cands, confirmed, strong, ranked] = await Promise.all([
    db
      .select({ industry: organizations.industry })
      .from(organizations)
      .where(eq(organizations.id, orgId)),
    db
      .select({
        id: requisitions.id,
        title: requisitions.title,
        must: requisitions.mustHaveSkills,
        good: requisitions.goodToHaveSkills,
        createdAt: requisitions.createdAt,
      })
      .from(requisitions)
      .where(and(eq(requisitions.orgId, orgId), gte(requisitions.createdAt, since))),
    db
      .select({ skills: candidates.skills, createdAt: candidates.createdAt })
      .from(candidates)
      .where(eq(candidates.orgId, orgId)),
    db
      .select({ name: masterItems.name })
      .from(masterItems)
      .where(
        and(
          eq(masterItems.orgId, orgId),
          eq(masterItems.kind, "role_title"),
          eq(masterItems.active, true),
        ),
      ),
    // Strong fits per requisition (overall score 70+), from the matching engine.
    db
      .select({
        requisitionId: applications.requisitionId,
        n: sql<number>`count(distinct ${applications.candidateId})::int`,
      })
      .from(matchScores)
      .innerJoin(applications, eq(applications.id, matchScores.applicationId))
      .where(
        and(
          eq(matchScores.orgId, orgId),
          eq(applications.orgId, orgId),
          gte(matchScores.overallScore, 70),
        ),
      )
      .groupBy(applications.requisitionId),
    // …and from the whole-pool ranking behind Shortlists.
    db
      .select({
        requisitionId: profileMatchScores.requisitionId,
        n: sql<number>`count(distinct ${profileMatchScores.candidateId})::int`,
      })
      .from(profileMatchScores)
      .where(and(eq(profileMatchScores.orgId, orgId), gte(profileMatchScores.overallScore, 70)))
      .groupBy(profileMatchScores.requisitionId),
  ]);
  // Concept mode: the skills are the thesaurus concepts matching and search use.
  const concept = INDEX_SEARCH.on ? await loadConceptInputs(orgId, since) : null;
  const strongMatches: Record<string, number> = {};
  for (const r of [...strong, ...ranked])
    strongMatches[r.requisitionId] = Math.max(strongMatches[r.requisitionId] ?? 0, r.n);
  if (concept)
    return buildOrgOntology({
      industry: org[0]?.industry ?? null,
      ...concept,
      confirmedTitles: confirmed.map((c) => c.name),
      strongMatches,
    });
  return buildOrgOntology({
    industry: org[0]?.industry ?? null,
    requisitions: reqs.map((r) => ({
      id: r.id,
      title: r.title,
      skills: [...((r.must as string[] | null) ?? []), ...((r.good as string[] | null) ?? [])],
      createdAt: r.createdAt,
    })),
    candidates: cands.map((c) => ({
      skills: (c.skills as string[] | null) ?? [],
      createdAt: c.createdAt,
    })),
    confirmedTitles: confirmed.map((c) => c.name),
    strongMatches,
  });
}
