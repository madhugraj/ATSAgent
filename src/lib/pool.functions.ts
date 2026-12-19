/**
 * Talent pool, filtered and paged on the server. The browser used to download
 * the whole pool, every application, score and verification (megabytes for a
 * large pool) and filter it locally; now it gets one page plus the counts and
 * filter options (perf plan, Phase 2).
 */
import { createServerFn } from "@tanstack/react-start";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";

import { applications, candidateVerifications, matchScores, requisitions } from "@db/schema";
import { db } from "../server/db";
import { requireOrg } from "./auth.middleware";
import { requireCapability } from "./capabilities.server";
import type { Application, CandidateVerification, MatchScore } from "./data";
import { findDuplicateGroups, freshness } from "./dedupe";
import { loadPoolCandidates } from "./pool-list.server";
import type { PoolSearch, SearchNotice } from "../server/thesaurus/pool-search.server";
import {
  buildPoolRows,
  filterPoolRows,
  poolColumnOptions,
  poolFiltersSchema,
  rankPoolRows,
  type PoolCandidate,
  type PoolRow,
} from "./pool-table";

/** Rows per page in the list; CSV export asks for up to POOL_EXPORT_LIMIT. */
export const POOL_PAGE_SIZE = 100;
/** Most rows one CSV export holds; a larger match exports the most relevant this many. */
export const POOL_EXPORT_LIMIT = 10_000;

function snake<T>(row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row))
    out[key.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)] =
      value instanceof Date ? value.toISOString() : value;
  return out as T;
}

export type PoolPage = {
  /** Candidates in the pool before filters. */
  total: number;
  /** Candidates matching the filters. */
  matched: number;
  /**
   * Of those, CVs a job portal limits to the role they came for (pool_use
   * role_only): listed here, but left out of Aditi's counts and every other
   * role's matching — so the two numbers always reconcile.
   */
  roleOnly: number;
  rows: PoolRow[];
  /** Filter options; only on the first page (offset 0), later pages reuse them. */
  options: ReturnType<typeof poolColumnOptions> | null;
  /**
   * How the search box was read, when there is one: rows are then ranked by
   * relevance, and `notices` names any part of the search that could not run
   * (so fewer results are never silent).
   */
  search: { ranked: true; notices: SearchNotice[]; phrases: number } | null;
};

/** Every match as [candidateId, primaryApplicationId, createdAt] — bulk select across pages. */
export type PoolMatch = [string, string | null, string];

const pageInput = z.object({
  filters: poolFiltersSchema,
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(POOL_EXPORT_LIMIT).default(POOL_PAGE_SIZE),
});

async function poolRows(orgId: string) {
  const [cands, apps, scores, verifs, roles] = await Promise.all([
    loadPoolCandidates(orgId, { historyCount: true }),
    db.select().from(applications).where(eq(applications.orgId, orgId)),
    db
      .selectDistinctOn([matchScores.applicationId], {
        applicationId: matchScores.applicationId,
        overallScore: matchScores.overallScore,
      })
      .from(matchScores)
      .where(eq(matchScores.orgId, orgId))
      .orderBy(matchScores.applicationId, desc(matchScores.computedAt), desc(matchScores.id)),
    db
      .selectDistinctOn([candidateVerifications.candidateId], {
        candidateId: candidateVerifications.candidateId,
        authenticityScore: candidateVerifications.authenticityScore,
        redFlags: candidateVerifications.redFlags,
        summary: candidateVerifications.summary,
      })
      .from(candidateVerifications)
      .where(eq(candidateVerifications.orgId, orgId))
      .orderBy(candidateVerifications.candidateId, desc(candidateVerifications.createdAt)),
    db
      .select({ id: requisitions.id, title: requisitions.title, code: requisitions.code })
      .from(requisitions)
      .where(eq(requisitions.orgId, orgId)),
  ]);
  return buildPoolRows({
    candidates: cands.map((c) => snake<PoolCandidate>(c)),
    applications: apps.map((a) => snake<Application>(a)),
    scores: scores.map((s) => snake<MatchScore>(s)),
    verifications: verifs.map((v) => snake<CandidateVerification>(v)),
    roles,
  });
}

/**
 * A list row carries only what the table, the side panel's first paint and the
 * CSV export read; the panel loads the full record (getCandidate) on select.
 * The resume preview is cut to one character because the list only tests
 * whether there is CV text.
 */
function listRow(r: PoolRow): PoolRow {
  const {
    org_id: _org,
    file_hash: _hash,
    last_synced_at: _synced,
    resume_text,
    ...candidate
  } = r.candidate as PoolCandidate & { file_hash?: unknown; last_synced_at?: unknown };
  return {
    ...r,
    candidate: {
      ...candidate,
      resume_text: resume_text?.trim() ? resume_text.trim().slice(0, 1) : null,
    } as PoolCandidate,
  };
}

export const poolPage = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.pool")])
  .validator((data: unknown) => pageInput.parse(data))
  .handler(async ({ data, context }): Promise<PoolPage> => {
    const rows = await poolRows(context.orgId);
    const { matched, search } = await searchPool(context.orgId, context.userId, rows, data.filters);
    return {
      total: rows.length,
      matched: matched.length,
      roleOnly: matched.filter((r) => r.candidate.pool_use === "role_only").length,
      rows: matched.slice(data.offset, data.offset + data.limit).map(listRow),
      options: data.offset === 0 ? poolColumnOptions(rows) : null,
      search: search
        ? { ranked: true, notices: search.notices, phrases: search.phrases }
        : data.filters.q.trim()
          ? { ranked: true, notices: [], phrases: 0 }
          : null,
    };
  });

/** The full match list, fetched only once someone starts selecting rows. */
export const poolMatches = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.pool")])
  .validator((data: unknown) => z.object({ filters: poolFiltersSchema }).parse(data))
  .handler(async ({ data, context }): Promise<PoolMatch[]> => {
    const rows = await poolRows(context.orgId);
    const { matched } = await searchPool(context.orgId, context.userId, rows, data.filters);
    return matched.map((r) => [r.candidate.id, r.primary?.id ?? null, r.candidate.created_at]);
  });

export type HomePoolSummary = {
  total: number;
  health: {
    fresh: number;
    aging: number;
    stale: number;
    groups: number;
    dupRows: number;
    noEmail: number;
    noSkills: number;
    untapped: number;
  };
  /** Top six sources as [source, count]. */
  sourceMix: [string, number][];
  /** Name and employer of every candidate with an application (Home's queue). */
  people: Record<
    string,
    { id: string; full_name: string; current_employer: string | null; location: string | null }
  >;
};

/**
 * Home's pool analytics, computed on the server. Home used to download the
 * whole candidate directory (~1.9 MB for 1,500 candidates) to count these.
 */
export const homePoolSummary = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.pool")])
  .handler(async ({ context }): Promise<HomePoolSummary> => {
    const orgId = context.orgId;
    const [cands, apps] = await Promise.all([
      loadPoolCandidates(orgId),
      db
        .select({ candidateId: applications.candidateId })
        .from(applications)
        .where(eq(applications.orgId, orgId)),
    ]);
    const pool = cands.map((c) => snake<PoolCandidate>(c));
    const pooled = new Set(apps.map((a) => a.candidateId));

    const health = {
      fresh: 0,
      aging: 0,
      stale: 0,
      groups: 0,
      dupRows: 0,
      noEmail: 0,
      noSkills: 0,
      untapped: 0,
    };
    const sources = new Map<string, number>();
    const people: HomePoolSummary["people"] = {};
    for (const c of pool) {
      health[freshness(c).tier]++;
      if (!c.email || c.email.endsWith("@import.local")) health.noEmail++;
      if ((c.skills ?? []).length === 0) health.noSkills++;
      if (pooled.has(c.id))
        people[c.id] = {
          id: c.id,
          full_name: c.full_name,
          current_employer: c.current_employer ?? null,
          location: c.location ?? null,
        };
      else health.untapped++;
      sources.set(c.source, (sources.get(c.source) ?? 0) + 1);
    }
    const groups = findDuplicateGroups(pool);
    health.groups = groups.length;
    health.dupRows = groups.reduce((s, g) => s + g.members.length, 0);

    return {
      total: pool.length,
      health,
      sourceMix: [...sources.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6),
      people,
    };
  });

/**
 * Filter the pool and, when the search box is used, rank it by relevance. The
 * CV content is read by thesaurus and meaning on the server
 * (src/server/thesaurus/pool-search.server.ts); names, employer, place and
 * education are matched as whole words in filterPoolRows.
 */
async function searchPool(
  orgId: string,
  userId: string,
  rows: PoolRow[],
  filters: z.infer<typeof poolFiltersSchema>,
): Promise<{ matched: PoolRow[]; search: PoolSearch | undefined }> {
  const { poolSearch } = await import("../server/thesaurus/pool-search.server");
  const { poolQueryText } = await import("./search-query");
  // The page's own field matching reads the same text the server searched.
  filters = { ...filters, q: poolQueryText(filters.q) };
  const search = await poolSearch(orgId, filters.q);
  const matched = filterPoolRows(
    rows,
    filters,
    search ? { userId, textIds: search.ids, textMode: search.mode } : { userId },
  );
  return { matched: rankPoolRows(matched, filters.q, search?.relevance), search };
}
