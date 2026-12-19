/**
 * Which CVs in the talent pool are written in a given language. Detection is
 * refreshed on demand for every CV whose text changed since it was last read
 * (cv_language_of ≠ md5(resume_text)), so no CV writer has to remember it.
 */
import { and, eq, isNotNull, ne, or, isNull, sql } from "drizzle-orm";

import { db } from "../db";
import { candidates } from "@db/schema";
import { CV_LANGUAGE_NAMES, cvLanguageCode, detectCvLanguage } from "./cv-language";
import { poolSkillSearch, type PoolSkillQuery } from "./pool-skill-search.server";

/** Re-detect the CV language of every candidate in the org whose text changed. */
export async function refreshCvLanguages(orgId: string): Promise<number> {
  const stale = await db
    .select({
      id: candidates.id,
      text: candidates.resumeText,
      md5: sql<string>`md5(${candidates.resumeText})`,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.orgId, orgId),
        isNotNull(candidates.resumeText),
        or(
          isNull(candidates.cvLanguageOf),
          ne(candidates.cvLanguageOf, sql`md5(${candidates.resumeText})`),
        ),
      ),
    );
  for (const r of stale) {
    await db
      .update(candidates)
      .set({ cvLanguage: detectCvLanguage(r.text), cvLanguageOf: r.md5 })
      .where(and(eq(candidates.orgId, orgId), eq(candidates.id, r.id)));
  }
  return stale.length;
}

/**
 * CVs written in `language`, optionally narrowed to ones whose skills or text
 * mention every given keyword. Also returns how the pool splits by CV language.
 */
export async function cvLanguageSearch(
  orgId: string,
  i: { language: string; keywords?: string[] | undefined },
) {
  const code = cvLanguageCode(i.language);
  if (!code) {
    return {
      supported: false,
      note: `CV language detection covers ${Object.values(CV_LANGUAGE_NAMES).join(", ")} only.`,
    };
  }
  await refreshCvLanguages(orgId);
  const split = await db
    .select({ lang: candidates.cvLanguage, n: sql<number>`count(*)::int` })
    .from(candidates)
    .where(and(eq(candidates.orgId, orgId), isNotNull(candidates.resumeText)))
    .groupBy(candidates.cvLanguage);
  const poolByCvLanguage = Object.fromEntries(
    split.map((s) => [s.lang ? (CV_LANGUAGE_NAMES[s.lang] ?? s.lang) : "unclear", s.n]),
  );

  const keywords = (i.keywords ?? [])
    .map((k) => k.trim())
    .filter(Boolean)
    .slice(0, 6);
  // Each keyword through the organisation thesaurus: "RAN" also finds Radio
  // Access Network, and abbreviations match as written ("ran the team" never).
  const { expandKeyword, keywordSql } = await import("../thesaurus/thesaurus.server");
  const expanded = await Promise.all(keywords.map((k) => expandKeyword(orgId, k)));
  const keywordMatch = expanded.map(keywordSql);
  const rows = await db
    .select({
      candidateId: candidates.id,
      name: candidates.fullName,
      location: candidates.location,
      experienceYears: candidates.experienceYears,
    })
    .from(candidates)
    .where(and(eq(candidates.orgId, orgId), eq(candidates.cvLanguage, code), ...keywordMatch))
    .limit(200);

  return {
    supported: true,
    language: CV_LANGUAGE_NAMES[code],
    keywords,
    searchedAs: expanded.map((k) => ({
      keyword: k.asked,
      means: k.concept,
      forms: [...k.exact, ...k.texts].slice(0, 8),
    })),
    cvsWrittenInLanguage: rows.length,
    poolByCvLanguage,
    examples: rows.slice(0, 10),
  };
}

/**
 * CVs in the talent pool that mention the keywords (every one by default),
 * read through the organisation thesaurus ("RAN" also finds Radio Access
 * Network; abbreviations match as written). The true count, how it splits by
 * CV language, and one page of the CVs in a fixed order — the same question
 * always gives the same answer (src/server/candidates/pool-skill-search.server.ts).
 */
export async function cvKeywordSearch(
  orgId: string,
  i: Omit<PoolSkillQuery, "skills"> & { keywords: string[] },
) {
  const res = await poolSkillSearch(orgId, { ...i, skills: i.keywords });
  return {
    searchedAs: res.searchedAs,
    match: res.match,
    filters: res.filters,
    cvs: res.total,
    // Also mention the keywords, but a job portal's terms limit them to the role
    // they came for: on the Talent pool page (badged "Role only"), not reusable.
    roleOnlyCvs: res.roleOnly,
    byCvLanguage: res.byCvLanguage,
    offset: res.offset,
    nextOffset: res.nextOffset,
    candidates: res.rows.map((r) => ({
      candidateId: r.candidateId,
      name: r.name,
      page: `/candidates/${r.candidateId}`,
      experienceYears: r.experienceYears,
      location: r.location,
      shows: r.matched,
    })),
  };
}
