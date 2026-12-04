/**
 * Which CVs in the talent pool are written in a given language. Detection is
 * refreshed on demand for every CV whose text changed since it was last read
 * (cv_language_of ≠ md5(resume_text)), so no CV writer has to remember it.
 */
import { and, eq, isNotNull, ne, or, isNull, sql } from "drizzle-orm";

import { db } from "../db";
import { candidates } from "@db/schema";
import { CV_LANGUAGE_NAMES, cvLanguageCode, detectCvLanguage } from "./cv-language";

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
  const keywordMatch = keywords.map((k) => {
    const re = `\\m${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\M`;
    // Acronyms ("RAN", "SAP") match case-sensitively so "ran the team" is not a hit.
    const inText = /^[A-Z0-9]{2,6}$/.test(k)
      ? sql`${candidates.resumeText} ~ ${re}`
      : sql`${candidates.resumeText} ~* ${re}`;
    return sql`(${inText} or exists (select 1 from unnest(${candidates.skills}) s where s ilike ${k}))`;
  });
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
    cvsWrittenInLanguage: rows.length,
    poolByCvLanguage,
    examples: rows.slice(0, 10),
  };
}
