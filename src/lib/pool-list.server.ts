import { and, desc, eq, getTableColumns, isNull, sql } from "drizzle-orm";

import { candidates, orgPoolShares } from "@db/schema";
import { db } from "../server/db";
import { withSystem } from "../server/org-scope";
import { sharedFrom } from "./pool-share";

/** Characters of CV text the pool list carries (keyword pre-rank and "has a CV" checks). */
// Lists only need to know a CV exists (gap badges, "text only"); the dossier and
// scoring load the one candidate in full. 1,500 chars × 1,500 candidates was ~2 MB
// on every list page (2026-12-04 RCA).
const RESUME_PREVIEW_CHARS = 200;

/**
 * The caller's talent pool as the list screens see it: own candidates plus pools
 * shared under an active consortium agreement (scope enforced), slim columns.
 * Callers must pass the verified orgId from requireOrg.
 */
export async function loadPoolCandidates(orgId: string, opts: { historyCount?: boolean } = {}) {
  // Own pool, plus pools shared with us under an active consortium agreement.
  // The share's scope is ENFORCED here: a redacted share exposes only the
  // professional summary — never resume text, phone, email or CTC.
  const shares = await db
    .select({ ownerOrg: orgPoolShares.ownerOrg, scope: orgPoolShares.scope })
    .from(orgPoolShares)
    .where(and(eq(orgPoolShares.partnerOrg, orgId), eq(orgPoolShares.status, "active")));

  const isRedacted = (scope: string | null) => Boolean(scope && /redact/i.test(scope));
  const fullOwners = shares.filter((s) => !isRedacted(s.scope)).map((s) => s.ownerOrg);
  const redactedOwners = shares.filter((s) => isRedacted(s.scope)).map((s) => s.ownerOrg);

  // The pool list carries a CV preview, not the whole text: a large pool's full CVs
  // (megabytes) made every page that lists candidates stall the server. Screens that
  // need the full CV load the one candidate (getCandidate).
  // Columns no browser screen reads stay off the list wire (~0.5 MB per large
  // pool); getCandidate still returns the full row.
  const {
    addedBy: _addedBy,
    aiCallOptOutAt: _aiCallOptOutAt,
    careerMetrics: _careerMetrics,
    consentGiven: _consentGiven,
    cvLanguage: _cvLanguage,
    cvLanguageOf: _cvLanguageOf,
    externalId: _externalId,
    externalProvider: _externalProvider,
    managerEndorsed: _managerEndorsed,
    mergedIntoId: _mergedIntoId,
    referralSource: _referralSource,
    roleMatchCheckedAt: _roleMatchCheckedAt,
    syncStatus: _syncStatus,
    ...shownColumns
  } = getTableColumns(candidates);
  const listColumns = {
    ...shownColumns,
    resumeText: sql<string | null>`left(${candidates.resumeText}, ${RESUME_PREVIEW_CHARS})`,
    // Work history (~1.2 MB per large pool) is read only by the selected
    // candidate's dossier, which loads getCandidate.
    employmentHistory: sql<null>`null`,
    ...(opts.historyCount
      ? {
          employmentHistoryCount: sql<number>`coalesce(jsonb_array_length(case when jsonb_typeof(${candidates.employmentHistory}) = 'array' then ${candidates.employmentHistory} end), 0)`,
        }
      : {}),
  };
  const ownRows = await db
    .select(listColumns)
    .from(candidates)
    // Absorbed rows are tombstones after a merge (plan row 1).
    .where(and(eq(candidates.orgId, orgId), isNull(candidates.mergedIntoId)))
    .orderBy(desc(candidates.createdAt));

  const fullShared = fullOwners.length
    ? // Consortium pool: another organisation's rows, scope enforced above.
      await withSystem(() =>
        db
          .select(listColumns)
          .from(candidates)
          // CVs a portal limited to their role never leave the organisation (0045).
          .where(and(sharedFrom(fullOwners), isNull(candidates.mergedIntoId)))
          .orderBy(desc(candidates.createdAt)),
      )
    : [];

  const redactedShared = redactedOwners.length
    ? // Consortium pool: another organisation's rows, scope enforced above.
      await withSystem(() =>
        db
          .select({
            id: candidates.id,
            orgId: candidates.orgId,
            fullName: candidates.fullName,
            email: sql<string | null>`null`,
            phone: sql<string | null>`null`,
            location: candidates.location,
            source: candidates.source,
            experienceYears: candidates.experienceYears,
            currentCtc: sql<string | null>`null`,
            expectedCtc: sql<string | null>`null`,
            noticePeriodDays: candidates.noticePeriodDays,
            education: candidates.education,
            skills: candidates.skills,
            resumeText: sql<string | null>`null`,
            linkedinUrl: candidates.linkedinUrl,
            githubUrl: candidates.githubUrl,
            websiteUrl: candidates.websiteUrl,
            xUrl: candidates.xUrl,
            createdAt: candidates.createdAt,
          })
          .from(candidates)
          .where(and(sharedFrom(redactedOwners), isNull(candidates.mergedIntoId)))
          .orderBy(desc(candidates.createdAt)),
      )
    : [];

  return [...ownRows, ...fullShared, ...redactedShared] as Record<string, unknown>[];
}
