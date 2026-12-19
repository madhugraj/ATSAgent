/**
 * The one talent-pool search behind the HR copilot's counts (cv_keyword_search
 * and talent_availability) and the agents' check_talent_availability. The same
 * question always gives the same answer:
 *   - each skill is read through the organisation thesaurus and concept index
 *     only (`expandKeyword` / `keywordSql`): no AI step, so nothing varies run
 *     to run; a compound skill counts when its phrase or any part shows;
 *   - every CV in the pool is counted (no top-N cap), and years of experience
 *     and location are filters in the query, not judged afterwards;
 *   - rows come back in a fixed order (skills matched, then years, then id),
 *     so pages never overlap or shuffle.
 */
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";

import { db } from "../db";
import { candidates } from "@db/schema";
import { CV_LANGUAGE_NAMES } from "./cv-language";

/** Share of the asked skills a CV must show to count as a strong / partial fit. */
export const FIT = { strong: 0.8, partial: 0.5 };
export const POOL_PAGE_SIZE = 25;
export const MAX_SKILLS = 12;

export type SkillMatchMode = "all" | "most" | "any";

export type PoolSkillQuery = {
  skills: string[];
  /** all: every skill (default) · most: at least half · any: at least one. */
  match?: SkillMatchMode | undefined;
  experienceMin?: number | undefined;
  experienceMax?: number | undefined;
  location?: string | undefined;
  offset?: number | undefined;
  limit?: number | undefined;
};

export type PoolSkillRow = {
  candidateId: string;
  name: string;
  experienceYears: number | null;
  location: string | null;
  cvLanguage: string;
  internal: boolean;
  /** The asked skills this CV shows. */
  matched: string[];
  coverage: number;
};

const escapeLike = (s: string) =>
  s.split("\\").join("\\\\").split("%").join("\\%").split("_").join("\\_");

/** Distinct, trimmed skills in the order asked (case-insensitive). */
export function cleanSkills(skills: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of skills) {
    const s = raw.trim();
    if (!s || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
  }
  return out.slice(0, MAX_SKILLS);
}

/** How many of `n` skills a CV must show for each mode. */
export function needed(mode: SkillMatchMode, n: number): number {
  if (mode === "all") return n;
  if (mode === "any") return Math.min(1, n);
  return Math.max(1, Math.ceil(n * FIT.partial));
}

/** Fixed order: most skills shown, then most years, then id. Pure — unit-tested. */
export function comparePoolRows(a: PoolSkillRow, b: PoolSkillRow): number {
  return (
    b.matched.length - a.matched.length ||
    (b.experienceYears ?? -1) - (a.experienceYears ?? -1) ||
    (a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0)
  );
}

export async function poolSkillSearch(orgId: string, q: PoolSkillQuery, exclude?: SQL) {
  const skills = cleanSkills(q.skills);
  const mode: SkillMatchMode = q.match ?? "all";
  const { expandKeyword, keywordSql } = await import("../thesaurus/thesaurus.server");
  const { skillParts } = await import("../agents/talent-search.server");
  const expanded = await Promise.all(skills.map((s) => expandKeyword(orgId, s)));
  // A compound skill ("Python or TypeScript", "Cloud deployment (Docker,
  // Kubernetes)") is shown by its whole phrase or any of its parts.
  const parts = await Promise.all(
    skills.map((s) => Promise.all(skillParts(s).map((p) => expandKeyword(orgId, p)))),
  );
  const searchedAs = expanded.map((k) => ({
    keyword: k.asked,
    means: k.concept,
    forms: [...k.exact, ...k.texts].slice(0, 8),
  }));
  const filters = {
    experienceMin: q.experienceMin ?? null,
    experienceMax: q.experienceMax ?? null,
    location: q.location?.trim() || null,
  };
  const empty = {
    searchedAs,
    match: mode,
    filters,
    total: 0,
    strong: 0,
    partial: 0,
    /** Internal employees among the matches. */
    internal: 0,
    /** Matching CVs a portal limits to their own role: counted, never listed. */
    roleOnly: 0,
    byCvLanguage: {} as Record<string, number>,
    offset: 0,
    rows: [] as PoolSkillRow[],
    nextOffset: null as number | null,
  };
  if (!skills.length) return empty;

  const predicates = expanded.map((k, i) => {
    const each = [keywordSql(k), ...parts[i]!.map((p) => keywordSql(p))];
    return each.length === 1 ? each[0]! : sql`(${sql.join(each, sql` or `)})`;
  });
  const found = await db
    .select({
      candidateId: candidates.id,
      name: candidates.fullName,
      experienceYears: candidates.experienceYears,
      location: candidates.location,
      cvLanguage: candidates.cvLanguage,
      internal: candidates.isInternal,
      poolUse: candidates.poolUse,
      flags: sql<boolean[]>`array[${sql.join(
        predicates.map((p) => sql`coalesce(${p}, false)`),
        sql`, `,
      )}]`,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.orgId, orgId),
        // Absorbed rows are tombstones after a merge.
        isNull(candidates.mergedIntoId),
        // CVs a portal limited to their own role are never reused (migration
        // 0045): read here only to say how many were left out, never listed.
        ...(filters.experienceMin != null
          ? [sql`${candidates.experienceYears} >= ${filters.experienceMin}`]
          : []),
        ...(filters.experienceMax != null
          ? [sql`${candidates.experienceYears} <= ${filters.experienceMax}`]
          : []),
        ...(filters.location
          ? [sql`${candidates.location} ilike ${`%${escapeLike(filters.location)}%`}`]
          : []),
        ...(exclude ? [exclude] : []),
        sql`(${sql.join(predicates, sql` or `)})`,
      ),
    );

  const n = skills.length;
  const need = needed(mode, n);
  // Role-only CVs are counted, never listed or ranked: the talent pool page
  // shows them (badged), so Aditi says how many it left out.
  const roleOnly = found.filter(
    (r) => r.poolUse === "role_only" && skills.filter((_, i) => r.flags[i] === true).length >= need,
  ).length;
  const all: PoolSkillRow[] = found
    .filter((r) => r.poolUse !== "role_only")
    .map((r) => {
      const matched = skills.filter((_, i) => r.flags[i] === true);
      return {
        candidateId: r.candidateId,
        name: r.name,
        experienceYears: r.experienceYears == null ? null : Number(r.experienceYears),
        location: r.location,
        cvLanguage: r.cvLanguage ? (CV_LANGUAGE_NAMES[r.cvLanguage] ?? r.cvLanguage) : "unclear",
        internal: r.internal === true,
        matched,
        coverage: matched.length / n,
      };
    });
  const hits = all.filter((r) => r.matched.length >= need).sort(comparePoolRows);
  const byCvLanguage: Record<string, number> = {};
  for (const r of hits) byCvLanguage[r.cvLanguage] = (byCvLanguage[r.cvLanguage] ?? 0) + 1;
  const offset = Math.max(0, q.offset ?? 0);
  const limit = Math.min(Math.max(1, q.limit ?? POOL_PAGE_SIZE), 50);
  const rows = hits.slice(offset, offset + limit);
  return {
    ...empty,
    total: hits.length,
    strong: all.filter((r) => r.coverage >= FIT.strong).length,
    partial: all.filter((r) => r.coverage >= FIT.partial && r.coverage < FIT.strong).length,
    internal: hits.filter((r) => r.internal).length,
    roleOnly,
    byCvLanguage,
    offset,
    rows,
    nextOffset: offset + rows.length < hits.length ? offset + rows.length : null,
  };
}
