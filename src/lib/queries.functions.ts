/**
 * Org-scoped read layer for the UI.
 *
 * Every query the browser used to run against PostgREST (under RLS) is now a
 * server function scoped by the caller's verified organisation. Rows are
 * returned in the exact PostgREST wire shape routes were written against:
 * snake_case column names, ISO date strings.
 */
import { sharedFrom } from "./pool-share";
import { and, desc, eq, getTableColumns, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { db } from "../server/db";
import {
  aiInterviews,
  candidateNotes,
  candidateReferrals,
  candidateOwnershipEvents,
  applications,
  candidateAssessments,
  agentRuns,
  agentTasks,
  aiUsageEvents,
  candidateVerifications,
  candidates,
  departments,
  evaluations,
  interviews,
  jobDescriptions,
  matchScores,
  masterItems,
  offers,
  requisitions,
  socialProfiles,
  screeningKits,
  screeningRuns,
  stageEvents,
  talentRequestSuggestions,
  talentRequests,
  orgPoolShares,
} from "@db/schema";
import { requireOrg } from "./auth.middleware";

/** JSON-safe value — what a server function is allowed to return. */
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** camelCase drizzle row → PostgREST-style snake_case row with ISO dates. */
function snakeRow(row: Record<string, unknown>): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)] =
      value instanceof Date ? value.toISOString() : (value as Json);
  }
  return out;
}

function snakeRows(rows: Record<string, unknown>[]): Record<string, Json>[] {
  return rows.map((r) => snakeRow(r));
}

/** snakeRows, minus server-internal columns (engine/model ids never reach a client). */
function snakeRowsWithout(rows: Record<string, unknown>[], drop: string[]): Record<string, Json>[] {
  return rows.map((r) => {
    const copy = { ...r };
    for (const key of drop) delete copy[key];
    return snakeRow(copy);
  });
}

export const listDepartments = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db
      .select()
      .from(departments)
      .where(eq(departments.orgId, context.orgId))
      .orderBy(departments.name);
    return snakeRows(rows);
  });

export const listMasterItems = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db
      .select()
      .from(masterItems)
      .where(and(eq(masterItems.orgId, context.orgId), eq(masterItems.active, true)))
      .orderBy(masterItems.sortOrder, masterItems.name);
    return snakeRows(rows);
  });

export const listRequisitions = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db
      .select()
      .from(requisitions)
      .where(eq(requisitions.orgId, context.orgId))
      .orderBy(desc(requisitions.createdAt));
    return snakeRows(rows);
  });

export const getRequisition = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) => z.object({ id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const [row] = await db
      .select()
      .from(requisitions)
      .where(and(eq(requisitions.id, data.id), eq(requisitions.orgId, context.orgId)))
      .limit(1);
    return row ? snakeRow(row) : null;
  });

export const listJobDescriptions = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) => z.object({ requisitionId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const rows = await db
      .select()
      .from(jobDescriptions)
      .where(
        and(
          eq(jobDescriptions.requisitionId, data.requisitionId),
          eq(jobDescriptions.orgId, context.orgId),
        ),
      )
      .orderBy(desc(jobDescriptions.version));
    return snakeRows(rows);
  });

/** postgres-js returns a row-list Array (drizzle passes it through); accept
 * either shape defensively — an empty result must never look like a bug. */
function execRows(res: unknown): Record<string, unknown>[] {
  if (Array.isArray(res)) return res as Record<string, unknown>[];
  const r = res as { rows?: Record<string, unknown>[] } | null;
  return r?.rows ?? [];
}

/**
 * Latest JD version per requisition — the status chip only. JD body text never
 * rides along. Writers of job_descriptions MUST invalidate ["jd_statuses"].
 */
export type JdStatusRow = { requisition_id: string; status: string; version: number };

export const listLatestJdStatuses = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }): Promise<JdStatusRow[]> => {
    // distinct on requires the leading order-by columns — do not simplify.
    const res = await db.execute(sql`
      select distinct on (requisition_id)
             requisition_id, status::text as status, version
      from job_descriptions
      where org_id = ${context.orgId}
      order by requisition_id, version desc
    `);
    return execRows(res).map((r) => ({
      requisition_id: String(r["requisition_id"]),
      status: String(r["status"]),
      version: Number(r["version"]),
    }));
  });

/** Characters of CV text the pool list carries (keyword pre-rank and "has a CV" checks). */
// Lists only need to know a CV exists (gap badges, "text only"); the dossier and
// scoring load the one candidate in full. 1,500 chars × 1,500 candidates was ~2 MB
// on every list page (2026-12-04 RCA).
const RESUME_PREVIEW_CHARS = 200;

export const listCandidates = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    // Own pool, plus pools shared with us under an active consortium agreement.
    // The share's scope is ENFORCED here: a redacted share exposes only the
    // professional summary — never resume text, phone, email or CTC.
    const shares = await db
      .select({ ownerOrg: orgPoolShares.ownerOrg, scope: orgPoolShares.scope })
      .from(orgPoolShares)
      .where(and(eq(orgPoolShares.partnerOrg, context.orgId), eq(orgPoolShares.status, "active")));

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
    };
    const ownRows = await db
      .select(listColumns)
      .from(candidates)
      // Absorbed rows are tombstones after a merge (plan row 1).
      .where(and(eq(candidates.orgId, context.orgId), isNull(candidates.mergedIntoId)))
      .orderBy(desc(candidates.createdAt));

    const fullShared = fullOwners.length
      ? await db
          .select(listColumns)
          .from(candidates)
          // CVs a portal limited to their role never leave the organisation (0045).
          .where(and(sharedFrom(fullOwners), isNull(candidates.mergedIntoId)))
          .orderBy(desc(candidates.createdAt))
      : [];

    const redactedShared = redactedOwners.length
      ? await db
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
          .orderBy(desc(candidates.createdAt))
      : [];

    return snakeRows([...ownRows, ...fullShared, ...redactedShared] as never);
  });

/* --------------------------------------------------- ⌘K global search */

export type SearchCandidate = {
  id: string;
  full_name: string;
  email: string | null;
  location: string | null;
  experience_years: number | string | null;
  /** True = row came from a REDACTED consortium share: email/phone/CTC are NULL server-side. */
  via_partner_pool: boolean;
};
export type SearchRequisition = { id: string; code: string; title: string; status: string };
export type GlobalSearchResult = {
  candidates: SearchCandidate[];
  requisitions: SearchRequisition[];
};

/**
 * ⌘K palette search. Never selects resume_text/phone/CTC; the redacted-share
 * branch nulls email in the projection AND excludes email from its WHERE — a
 * partner user may not even probe "does email-X exist in the shared pool?".
 */
export const globalSearch = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) => z.object({ term: z.string().max(80) }).parse(data))
  .handler(async ({ data, context }): Promise<GlobalSearchResult> => {
    const clean = data.term
      .trim()
      .slice(0, 80)
      .replace(/[%_\\]/g, "");
    if (clean.length < 2) return { candidates: [], requisitions: [] };
    const pattern = `%${clean}%`;

    const reqRows = await db
      .select({
        id: requisitions.id,
        code: requisitions.code,
        title: requisitions.title,
        status: requisitions.status,
      })
      .from(requisitions)
      .where(
        and(
          eq(requisitions.orgId, context.orgId),
          or(ilike(requisitions.code, pattern), ilike(requisitions.title, pattern)),
        ),
      )
      .orderBy(desc(requisitions.createdAt))
      .limit(5);

    // Share resolution copied from listCandidates (active shares, /redact/i scope).
    const shares = await db
      .select({ ownerOrg: orgPoolShares.ownerOrg, scope: orgPoolShares.scope })
      .from(orgPoolShares)
      .where(and(eq(orgPoolShares.partnerOrg, context.orgId), eq(orgPoolShares.status, "active")));
    const isRedacted = (scope: string | null) => Boolean(scope && /redact/i.test(scope));
    const fullOwners = shares.filter((s) => !isRedacted(s.scope)).map((s) => s.ownerOrg);
    const redactedOwners = shares.filter((s) => isRedacted(s.scope)).map((s) => s.ownerOrg);

    const slim = {
      id: candidates.id,
      fullName: candidates.fullName,
      email: candidates.email,
      location: candidates.location,
      experienceYears: candidates.experienceYears,
    };
    const visibleMatch = or(
      ilike(candidates.fullName, pattern),
      ilike(candidates.location, pattern),
    );
    const emailMatch = ilike(candidates.email, pattern);
    const ownRows = await db
      .select(slim)
      .from(candidates)
      .where(and(eq(candidates.orgId, context.orgId), or(visibleMatch, emailMatch)))
      .orderBy(desc(candidates.createdAt))
      .limit(8);
    const fullRows = fullOwners.length
      ? await db
          .select(slim)
          .from(candidates)
          .where(and(sharedFrom(fullOwners), or(visibleMatch, emailMatch)))
          .orderBy(desc(candidates.createdAt))
          .limit(8)
      : [];
    // Redacted partners: match on name/location only — never email.
    const redactedRows = redactedOwners.length
      ? await db
          .select({
            id: candidates.id,
            fullName: candidates.fullName,
            email: sql<string | null>`null`,
            location: candidates.location,
            experienceYears: candidates.experienceYears,
          })
          .from(candidates)
          .where(and(sharedFrom(redactedOwners), visibleMatch))
          .orderBy(desc(candidates.createdAt))
          .limit(8)
      : [];

    const rank = (r: { fullName: string | null; own: boolean }) => {
      const prefix = r.fullName?.toLowerCase().startsWith(clean.toLowerCase()) ? 0 : 1;
      return prefix * 10 + (r.own ? 0 : 1);
    };
    const pool = [
      ...ownRows.map((r) => ({ ...r, own: true })),
      ...fullRows.map((r) => ({ ...r, own: false })),
      ...redactedRows.map((r) => ({ ...r, own: false })),
    ]
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, 6);

    return {
      candidates: pool.map((r) => ({
        id: r.id,
        full_name: r.fullName,
        email: r.email,
        location: r.location,
        experience_years: r.experienceYears,
        via_partner_pool: !r.own,
      })),
      requisitions: reqRows,
    };
  });

export const getCandidate = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) => z.object({ id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const [row] = await db
      .select()
      .from(candidates)
      .where(and(eq(candidates.id, data.id), eq(candidates.orgId, context.orgId)))
      .limit(1);
    return row ? snakeRow(row) : null;
  });

export const listApplications = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db.select().from(applications).where(eq(applications.orgId, context.orgId));
    return snakeRows(rows);
  });

export const listMatchScores = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    // Every consumer reads the latest score per application (latestScores);
    // re-scores kept every historical row on the wire.
    const rows = await db
      .selectDistinctOn([matchScores.applicationId])
      .from(matchScores)
      .where(eq(matchScores.orgId, context.orgId))
      .orderBy(matchScores.applicationId, desc(matchScores.computedAt));
    rows.sort((a, b) => +new Date(b.computedAt) - +new Date(a.computedAt));
    return snakeRows(rows);
  });

export const listSocialProfiles = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db
      .select()
      .from(socialProfiles)
      .where(eq(socialProfiles.orgId, context.orgId));
    return snakeRows(rows);
  });

export const listEvaluations = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db
      .select()
      .from(evaluations)
      .where(eq(evaluations.orgId, context.orgId))
      .orderBy(desc(evaluations.createdAt));
    return snakeRows(rows);
  });

export const listInterviews = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db
      .select()
      .from(interviews)
      .where(eq(interviews.orgId, context.orgId))
      .orderBy(interviews.scheduledAt);
    return snakeRows(rows);
  });

export const listOffers = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db
      .select()
      .from(offers)
      .where(eq(offers.orgId, context.orgId))
      .orderBy(desc(offers.createdAt));
    return snakeRows(rows);
  });

export const listAiInterviews = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db.select().from(aiInterviews).where(eq(aiInterviews.orgId, context.orgId));
    return snakeRows(rows);
  });

export const listStageEvents = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) =>
    z.object({ applicationIds: z.array(z.string().uuid()) }).parse(data),
  )
  .handler(async ({ data, context }) => {
    if (!data.applicationIds.length) return [];
    const rows = await db
      .select()
      .from(stageEvents)
      .where(
        and(
          inArray(stageEvents.applicationId, data.applicationIds),
          eq(stageEvents.orgId, context.orgId),
        ),
      )
      .orderBy(desc(stageEvents.createdAt));
    return snakeRows(rows);
  });

export const listVerifications = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db
      .select()
      .from(candidateVerifications)
      .where(eq(candidateVerifications.orgId, context.orgId))
      .orderBy(desc(candidateVerifications.createdAt));
    return snakeRows(rows);
  });

export const listCandidateVerifications = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) => z.object({ candidateId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const rows = await db
      .select()
      .from(candidateVerifications)
      .where(
        and(
          eq(candidateVerifications.candidateId, data.candidateId),
          eq(candidateVerifications.orgId, context.orgId),
        ),
      )
      .orderBy(desc(candidateVerifications.createdAt));
    return snakeRowsWithout(rows, ["model"]);
  });

export const listCandidateAssessments = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) => z.object({ candidateId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const rows = await db
      .select()
      .from(candidateAssessments)
      .where(
        and(
          eq(candidateAssessments.candidateId, data.candidateId),
          eq(candidateAssessments.orgId, context.orgId),
        ),
      )
      .orderBy(desc(candidateAssessments.createdAt));
    return snakeRowsWithout(rows, ["model"]);
  });

/** Every graded screening call in the organisation, newest first (PostgREST wire shape). */
export const listAllScreeningRuns = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db
      .select()
      .from(screeningRuns)
      .where(eq(screeningRuns.orgId, context.orgId))
      .orderBy(desc(screeningRuns.createdAt));
    return snakeRowsWithout(rows, ["engine", "audio_engine"]);
  });

/* ------------------------------------------------- team & sharing (0030) */

export const listCandidateReferrals = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db
      .select()
      .from(candidateReferrals)
      .where(eq(candidateReferrals.orgId, context.orgId))
      .orderBy(desc(candidateReferrals.createdAt));
    return snakeRows(rows);
  });

export const listTalentRequests = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db
      .select()
      .from(talentRequests)
      .where(eq(talentRequests.orgId, context.orgId))
      .orderBy(desc(talentRequests.createdAt));
    return snakeRows(rows);
  });

export const listTalentRequestSuggestions = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    const rows = await db
      .select()
      .from(talentRequestSuggestions)
      .where(eq(talentRequestSuggestions.orgId, context.orgId))
      .orderBy(desc(talentRequestSuggestions.createdAt));
    return snakeRows(rows);
  });

export const listCandidateNotes = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) => z.object({ candidateId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const rows = await db
      .select()
      .from(candidateNotes)
      .where(
        and(
          eq(candidateNotes.orgId, context.orgId),
          eq(candidateNotes.candidateId, data.candidateId),
        ),
      )
      .orderBy(desc(candidateNotes.createdAt));
    return snakeRows(rows);
  });

export const listCandidateScreeningKits = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) => z.object({ candidateId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const rows = await db
      .select()
      .from(screeningKits)
      .where(
        and(
          eq(screeningKits.orgId, context.orgId),
          eq(screeningKits.candidateId, data.candidateId),
        ),
      )
      .orderBy(desc(screeningKits.createdAt));
    return snakeRowsWithout(rows, ["engine"]);
  });

export const listCandidateScreeningRuns = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) => z.object({ candidateId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const rows = await db
      .select()
      .from(screeningRuns)
      .where(
        and(
          eq(screeningRuns.orgId, context.orgId),
          eq(screeningRuns.candidateId, data.candidateId),
        ),
      )
      .orderBy(desc(screeningRuns.createdAt));
    return snakeRowsWithout(rows, ["engine", "audio_engine"]);
  });

export const listOwnershipEvents = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) => z.object({ candidateId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const rows = await db
      .select()
      .from(candidateOwnershipEvents)
      .where(
        and(
          eq(candidateOwnershipEvents.orgId, context.orgId),
          eq(candidateOwnershipEvents.candidateId, data.candidateId),
        ),
      )
      .orderBy(desc(candidateOwnershipEvents.createdAt));
    return snakeRows(rows);
  });

/**
 * Candidate-wise agent activity (the candidate dossier's agent tab): every
 * agent run about this candidate — type, version, goal, steps, status — with
 * its HITL gate decisions and the AI calls (tokens, feature, outcome) it
 * consumed. Org-scoped; metadata only, never transcript or CV content.
 */
export type CandidateAgentActivityRun = {
  id: string;
  agentType: string;
  status: string;
  definitionVersion: string | null;
  goal: string;
  stepCount: number;
  createdAt: string;
  applicationId: string | null;
  tokens: number;
  aiCalls: number;
  aiErrors: number;
  tasks: { id: string; kind: string; status: string; title: string; createdAt: string }[];
};

export type CandidateAgentActivity = {
  applications: { id: string; requisitionId: string | null; stage: string | null }[];
  runs: CandidateAgentActivityRun[];
  usageByFeature: { feature: string; requests: number; errors: number; tokens: number }[];
};

export const listCandidateAgentActivity = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) => z.object({ candidateId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const [candidate] = await db
      .select({ id: candidates.id })
      .from(candidates)
      .where(and(eq(candidates.id, data.candidateId), eq(candidates.orgId, context.orgId)))
      .limit(1);
    if (!candidate) throw new Error("Candidate not found.");

    const apps = await db
      .select({
        id: applications.id,
        requisitionId: applications.requisitionId,
        stage: applications.stage,
      })
      .from(applications)
      .where(
        and(eq(applications.candidateId, data.candidateId), eq(applications.orgId, context.orgId)),
      );
    const appIds = apps.map((a) => a.id);

    // Runs reach a candidate through two doors: application subjects, and the
    // AI ledger's candidate stamp (batch scorers run at requisition level).
    const usageRunIds = (
      await db
        .selectDistinct({ runId: aiUsageEvents.agentRunId })
        .from(aiUsageEvents)
        .where(
          and(
            eq(aiUsageEvents.orgId, context.orgId),
            eq(aiUsageEvents.candidateId, data.candidateId),
          ),
        )
    )
      .map((r) => r.runId)
      .filter((r): r is string => Boolean(r));

    const runLink = appIds.length
      ? or(
          and(eq(agentRuns.subjectType, "application"), inArray(agentRuns.subjectId, appIds)),
          usageRunIds.length ? inArray(agentRuns.id, usageRunIds) : sql`false`,
        )
      : usageRunIds.length
        ? inArray(agentRuns.id, usageRunIds)
        : sql`false`;

    const runs = await db
      .select({
        id: agentRuns.id,
        agentType: agentRuns.agentType,
        status: agentRuns.status,
        definitionVersion: agentRuns.definitionVersion,
        goal: agentRuns.goal,
        stepCount: agentRuns.stepCount,
        subjectId: agentRuns.subjectId,
        createdAt: agentRuns.createdAt,
      })
      .from(agentRuns)
      .where(and(eq(agentRuns.orgId, context.orgId), runLink))
      .orderBy(desc(agentRuns.createdAt))
      .limit(50);
    const runIds = runs.map((r) => r.id);

    const usageRows = await db
      .select({
        agentRunId: aiUsageEvents.agentRunId,
        feature: aiUsageEvents.feature,
        status: aiUsageEvents.status,
        totalTokens: aiUsageEvents.totalTokens,
      })
      .from(aiUsageEvents)
      .where(
        and(
          eq(aiUsageEvents.orgId, context.orgId),
          appIds.length
            ? or(
                eq(aiUsageEvents.candidateId, data.candidateId),
                inArray(aiUsageEvents.applicationId, appIds),
              )
            : eq(aiUsageEvents.candidateId, data.candidateId),
        ),
      )
      .limit(400);

    const tasks = runIds.length
      ? await db
          .select({
            id: agentTasks.id,
            runId: agentTasks.runId,
            kind: agentTasks.kind,
            status: agentTasks.status,
            title: agentTasks.title,
            createdAt: agentTasks.createdAt,
          })
          .from(agentTasks)
          .where(inArray(agentTasks.runId, runIds))
          .orderBy(desc(agentTasks.createdAt))
      : [];

    const usageByFeatureMap = new Map<
      string,
      { feature: string; requests: number; errors: number; tokens: number }
    >();
    const tokensByRun = new Map<string, { tokens: number; calls: number; errors: number }>();
    for (const u of usageRows) {
      const f = usageByFeatureMap.get(u.feature) ?? {
        feature: u.feature,
        requests: 0,
        errors: 0,
        tokens: 0,
      };
      f.requests += 1;
      f.tokens += u.totalTokens ?? 0;
      if (u.status === "error") f.errors += 1;
      usageByFeatureMap.set(u.feature, f);
      const key = u.agentRunId ?? "";
      const r = tokensByRun.get(key) ?? { tokens: 0, calls: 0, errors: 0 };
      r.tokens += u.totalTokens ?? 0;
      r.calls += 1;
      if (u.status === "error") r.errors += 1;
      tokensByRun.set(key, r);
    }

    const activity: CandidateAgentActivity = {
      applications: apps.map((a) => ({
        id: a.id,
        requisitionId: a.requisitionId,
        stage: a.stage ?? null,
      })),
      runs: runs.map((r) => ({
        id: r.id,
        agentType: r.agentType,
        status: r.status,
        definitionVersion: r.definitionVersion ?? null,
        goal: r.goal,
        stepCount: r.stepCount,
        createdAt: r.createdAt.toISOString(),
        applicationId: r.subjectId ?? null,
        tokens: tokensByRun.get(r.id)?.tokens ?? 0,
        aiCalls: tokensByRun.get(r.id)?.calls ?? 0,
        aiErrors: tokensByRun.get(r.id)?.errors ?? 0,
        tasks: tasks
          .filter((t) => t.runId === r.id)
          .map((t) => ({
            id: t.id,
            kind: t.kind,
            status: t.status,
            title: t.title,
            createdAt: t.createdAt.toISOString(),
          })),
      })),
      usageByFeature: [...usageByFeatureMap.values()].sort((x, y) => y.tokens - x.tokens),
    };
    return activity;
  });

/**
 * One candidate's own records for the candidate page, instead of the org-wide
 * tables filtered in the browser (2026-12-04 RCA). Every query is org-scoped.
 */
export const getCandidateRecords = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        kind: z.enum([
          "applications",
          "match_scores",
          "social_profiles",
          "evaluations",
          "ai_interviews",
        ]),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const orgId = context.orgId;
    if (data.kind === "social_profiles") {
      const rows = await db
        .select()
        .from(socialProfiles)
        .where(and(eq(socialProfiles.orgId, orgId), eq(socialProfiles.candidateId, data.id)));
      return snakeRows(rows);
    }
    const apps = await db
      .select()
      .from(applications)
      .where(and(eq(applications.orgId, orgId), eq(applications.candidateId, data.id)));
    if (data.kind === "applications") return snakeRows(apps);
    const appIds = apps.map((a) => a.id);
    if (!appIds.length) return [];
    if (data.kind === "match_scores") {
      const rows = await db
        .select()
        .from(matchScores)
        .where(and(eq(matchScores.orgId, orgId), inArray(matchScores.applicationId, appIds)))
        .orderBy(desc(matchScores.computedAt));
      return snakeRows(rows);
    }
    if (data.kind === "evaluations") {
      const rows = await db
        .select()
        .from(evaluations)
        .where(and(eq(evaluations.orgId, orgId), inArray(evaluations.applicationId, appIds)))
        .orderBy(desc(evaluations.createdAt));
      return snakeRows(rows);
    }
    const rows = await db
      .select()
      .from(aiInterviews)
      .where(and(eq(aiInterviews.orgId, orgId), inArray(aiInterviews.applicationId, appIds)));
    return snakeRows(rows);
  });
