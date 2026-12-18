/**
 * The Talent pool search box, read by thesaurus and meaning only (no pattern
 * matching; docs/search-meaning-study.md §8): one phrase, or the boolean form
 * (`Java AND (Kafka OR RabbitMQ) NOT intern`, src/lib/search-query.ts) with
 * every phrase read the same way and the sets combined.
 *
 * What it adds over a plain set of ids:
 * - relevance per candidate, so the list is ranked by how closely each person
 *   answers the query rather than by date added;
 * - notices for parts that could not run (thesaurus, meaning, the CV index),
 *   so the person sees "meaning search unavailable" instead of fewer results;
 * - every phrase of a boolean query is read (there is no cap on phrases; the
 *   200-character box bounds them), a few at a time.
 */
import { and, eq, isNull } from "drizzle-orm";

import { candidates } from "@db/schema";
import {
  evaluateSearch,
  hasNot,
  isBooleanQuery,
  parseSearchQuery,
  searchTerms,
} from "@/lib/search-query";
import { db } from "../db";
import { log } from "../log";
import type { SearchPart } from "./semantic-search.server";

export type SearchNotice =
  | "thesaurus_unavailable"
  | "meaning_unavailable"
  | "search_failed"
  /** A boolean query whose CV lookup failed: it matches no one, and says so. */
  | "boolean_search_failed";

export type PoolSearch = {
  mode: "semantic" | "boolean";
  /** People the CV content answers (by thesaurus or meaning). */
  ids: Set<string>;
  /** Higher is closer; only people in `ids`. */
  relevance: Map<string, number>;
  /** Parts that could not run, in a fixed order. */
  notices: SearchNotice[];
  /** Phrases read (the boolean form reads each one). */
  phrases: number;
};

/** Phrases embedded and looked up at once. */
const PHRASE_CONCURRENCY = 4;

const NOTICE_OF: Record<SearchPart, SearchNotice> = {
  thesaurus: "thesaurus_unavailable",
  meaning: "meaning_unavailable",
  index: "search_failed",
};
const NOTICE_ORDER: SearchNotice[] = [
  "boolean_search_failed",
  "search_failed",
  "meaning_unavailable",
  "thesaurus_unavailable",
];

/**
 * A failed CV lookup means different things per mode: a single phrase still
 * matches names, employers, places and skills; a boolean query matches only
 * through the CV lookup, so it finds no one and must say that instead.
 */
function noticesOf(parts: Iterable<SearchPart>, boolean = false): SearchNotice[] {
  const set = new Set(
    [...parts].map((p) =>
      boolean && p === "index" ? ("boolean_search_failed" as const) : NOTICE_OF[p],
    ),
  );
  return NOTICE_ORDER.filter((n) => set.has(n));
}

/**
 * Read the search box. Undefined when there is nothing to search (fewer than
 * two characters, or a boolean query with no phrase). Never throws: a failure
 * comes back as an empty result with the "search_failed" notice.
 */
export async function poolSearch(orgId: string, q: string): Promise<PoolSearch | undefined> {
  const text = q.trim();
  if (text.length < 2) return undefined;
  const failed = (mode: PoolSearch["mode"], phrases: number): PoolSearch => ({
    mode,
    ids: new Set(),
    relevance: new Map(),
    notices: [mode === "boolean" ? "boolean_search_failed" : "search_failed"],
    phrases,
  });
  try {
    const { semanticMatch } = await import("./semantic-search.server");
    if (!isBooleanQuery(text)) {
      const m = await semanticMatch(orgId, text);
      return {
        mode: "semantic",
        ids: m.candidateIds,
        relevance: m.relevance,
        notices: noticesOf(m.unavailable),
        phrases: 1,
      };
    }
    const tree = parseSearchQuery(text);
    if (!tree) return undefined;
    const terms = searchTerms(tree);
    const hits = new Map<string, Map<string, number>>();
    const parts = new Set<SearchPart>();
    let next = 0;
    const worker = async () => {
      while (next < terms.length) {
        const t = terms[next++]!;
        const m = await semanticMatch(orgId, t);
        hits.set(t, m.relevance);
        for (const p of m.unavailable) parts.add(p);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PHRASE_CONCURRENCY, terms.length) }, worker));
    const everyone = hasNot(tree)
      ? (
          await db
            .select({ id: candidates.id })
            .from(candidates)
            .where(and(eq(candidates.orgId, orgId), isNull(candidates.mergedIntoId)))
        ).map((r) => r.id)
      : [];
    const relevance = evaluateSearch(tree, hits, () => everyone);
    return {
      mode: "boolean",
      ids: new Set(relevance.keys()),
      relevance,
      notices: noticesOf(parts, true),
      phrases: terms.length,
    };
  } catch (e) {
    log.warn("pool_search.failed", { org_id: orgId, error: e as Error });
    return failed(isBooleanQuery(text) ? "boolean" : "semantic", 0);
  }
}
