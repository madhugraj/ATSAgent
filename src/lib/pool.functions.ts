/**
 * Talent pool, filtered and paged on the server. The browser used to download
 * the whole pool, every application, score and verification (megabytes for a
 * large pool) and filter it locally; now it gets one page plus the counts and
 * filter options (perf plan, Phase 2).
 */
import { createServerFn } from "@tanstack/react-start";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { applications, candidates, candidateVerifications, matchScores } from "@db/schema";
import { db } from "../server/db";
import { requireOrg } from "./auth.middleware";
import { requireCapability } from "./capabilities.server";
import type { Application, CandidateVerification, MatchScore } from "./data";
import { loadPoolCandidates } from "./pool-list.server";
import {
  buildPoolRows,
  filterPoolRows,
  poolColumnOptions,
  poolFiltersSchema,
  type PoolCandidate,
  type PoolRow,
} from "./pool-table";

/** Rows per page in the list; CSV export asks for up to EXPORT_LIMIT. */
export const POOL_PAGE_SIZE = 100;
const EXPORT_LIMIT = 10_000;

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
  rows: PoolRow[];
  /** Every match as [candidateId, primaryApplicationId, createdAt] — bulk select across pages. */
  matchedIds: [string, string | null, string][];
  options: ReturnType<typeof poolColumnOptions>;
};

export const poolPage = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("matching.pool")])
  .validator((data: unknown) =>
    z
      .object({
        filters: poolFiltersSchema,
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(EXPORT_LIMIT).default(POOL_PAGE_SIZE),
      })
      .parse(data),
  )
  .handler(async ({ data, context }): Promise<PoolPage> => {
    const orgId = context.orgId;
    const [cands, apps, scores, verifs] = await Promise.all([
      loadPoolCandidates(orgId, { historyCount: true }),
      db.select().from(applications).where(eq(applications.orgId, orgId)),
      db
        .selectDistinctOn([matchScores.applicationId], {
          applicationId: matchScores.applicationId,
          overallScore: matchScores.overallScore,
        })
        .from(matchScores)
        .where(eq(matchScores.orgId, orgId))
        .orderBy(matchScores.applicationId, desc(matchScores.computedAt)),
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
    ]);

    const rows = buildPoolRows({
      candidates: cands.map((c) => snake<PoolCandidate>(c)),
      applications: apps.map((a) => snake<Application>(a)),
      scores: scores.map((s) => snake<MatchScore>(s)),
      verifications: verifs.map((v) => snake<CandidateVerification>(v)),
    });
    const matched = filterPoolRows(rows, data.filters, {
      userId: context.userId,
      textIds: await thesaurusHits(orgId, data.filters.q),
    });

    return {
      total: rows.length,
      matched: matched.length,
      rows: matched.slice(data.offset, data.offset + data.limit),
      matchedIds: matched.map((r) => [
        r.candidate.id,
        r.primary?.id ?? null,
        r.candidate.created_at,
      ]),
      options: poolColumnOptions(rows),
    };
  });

/**
 * People whose CV mentions the search as a glossary term — "RAN" also finds
 * Radio Access Network, and abbreviations match as written. Only when the
 * organisation's thesaurus knows the term (or it is an abbreviation), so a name
 * search never sweeps every CV that mentions the name.
 */
async function thesaurusHits(orgId: string, q: string): Promise<Set<string> | undefined> {
  const text = q.trim();
  if (text.length < 2) return undefined;
  try {
    const { expandKeyword, keywordSql } = await import("../server/thesaurus/thesaurus.server");
    const k = await expandKeyword(orgId, text);
    if (!k.concept && !k.exact.length) return undefined;
    const hits = await db
      .select({ id: candidates.id })
      .from(candidates)
      .where(and(eq(candidates.orgId, orgId), isNull(candidates.mergedIntoId), keywordSql(k)));
    return new Set(hits.map((h) => h.id));
  } catch {
    return undefined;
  }
}
