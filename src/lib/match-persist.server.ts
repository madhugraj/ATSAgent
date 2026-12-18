/**
 * Save one scored candidate (server core of persistMatchResult, also called by
 * matchPipeline for every row it scores, so a bulk run's results are on record
 * even when the browser goes offline, is closed or its session expires).
 *
 * - The match_scores row is org-scoped through the application row; missing
 *   must-haves and the recommendation are recomputed here, never taken from
 *   the caller.
 * - No duplicate rows (NEW-R16): the application row is locked for the check
 *   and insert, and a score whose fingerprint equals the latest saved one is
 *   not inserted again, so two runs finishing together save it once.
 * - A recruiter's override on the latest score is carried onto the new score
 *   (TC-35) and marked as kept, so the page asks for it to be reviewed instead
 *   of the verdict silently disappearing.
 * - Fresh social signals are upserted, and the optional applied → shortlisted
 *   promotion is journalled.
 */
import { and, desc, eq, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  jobDescriptions,
  matchScores,
  requisitions,
  socialProfiles,
} from "@db/schema";
import { db } from "../server/db";
import { CTC_CEILING_BLOCKER } from "./logistics";
import {
  DIRECTION_MISMATCH_FLAG,
  gatedRecommendation,
  INJECTION_HOLD_FLAG,
  LEVEL_MISMATCH_FLAG,
} from "./matching.server";
import { PersistInput, persistDataFor, type PersistData } from "./match-persist";
import type { MatchWire } from "./matching.server";
import { withScoreReuse, type Reused, type ScoreInputs } from "./score-reuse.server";
import { withScoringClaim } from "./scoring-lease.server";
import {
  CLOSED_REQUISITION_MESSAGE,
  hasMissingMustHaveFlag,
  matchWeightsProblem,
  missingMustHaveFlag,
  missingMustHaves,
} from "./scoring-rules";

export type PersistOutcome = {
  ok: true;
  /** False when the latest saved score already came from these same inputs. */
  saved: boolean;
  /** True when a recruiter override on the previous score was carried onto this one. */
  overrideKept: boolean;
};

export async function persistMatchCore(orgId: string, input: PersistData): Promise<PersistOutcome> {
  const data = PersistInput.parse(input);
  const [application] = await db
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      stage: applications.stage,
      requisitionId: applications.requisitionId,
      requisitionStatus: requisitions.status,
      requisitionMustHave: requisitions.mustHaveSkills,
      candidateSkills: candidates.skills,
    })
    .from(applications)
    .innerJoin(
      requisitions,
      and(eq(requisitions.id, applications.requisitionId), eq(requisitions.orgId, orgId)),
    )
    .innerJoin(
      candidates,
      and(eq(candidates.id, applications.candidateId), eq(candidates.orgId, orgId)),
    )
    .where(and(eq(applications.id, data.applicationId), eq(applications.orgId, orgId)))
    .limit(1);
  if (!application) throw new Error("Application not found");
  if (application.requisitionStatus === "closed") throw new Error(CLOSED_REQUISITION_MESSAGE);

  const s = data.score;
  // The weights travel with the score; they must still total 100. Custom
  // dimensions are not in this record, so with custom scores the built-ins
  // may total less, never more.
  const weightProblem = s.customScores?.length
    ? matchWeightsProblem(s.weights, [
        Math.max(
          0,
          100 - Object.values(s.weights).reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0),
        ),
      ])
    : matchWeightsProblem(s.weights);
  if (weightProblem) throw new Error(weightProblem);
  // Missing must-haves are recomputed here from the requisition's own list
  // (latest JD first, as the background scorer reads it), never taken from
  // the caller's flags alone.
  const [jd] = await db
    .select({ mustHave: jobDescriptions.mustHave })
    .from(jobDescriptions)
    .where(
      and(
        eq(jobDescriptions.requisitionId, application.requisitionId),
        eq(jobDescriptions.orgId, orgId),
      ),
    )
    .orderBy(desc(jobDescriptions.version))
    .limit(1);
  const mustHave = jd?.mustHave?.length ? jd.mustHave : (application.requisitionMustHave ?? []);
  const gaps = missingMustHaves(mustHave, {
    missing: s.missingSkills,
    matched: s.matchedSkills,
    skillsScore: s.skillsScore,
  });
  const riskFlags = [
    ...s.riskFlags.filter((f) => !hasMissingMustHaveFlag([f])),
    ...gaps.map(missingMustHaveFlag),
  ];
  // The model id never travels through the client; resolve it here so the
  // score row still records which engine produced the result.
  const { resolveAiConfig } = await import("./ai-gateway.server");
  const cfg = await resolveAiConfig(orgId);
  // The recommendation is recomputed here from the deterministic dimensions —
  // the caller's copy is display-only, never the basis for stage logic.
  const recommendation = gatedRecommendation(s.overallScore, {
    injectionSuspected: s.riskFlags.includes(INJECTION_HOLD_FLAG),
    experienceScore: s.experienceScore,
    levelMismatch: s.riskFlags.includes(LEVEL_MISMATCH_FLAG),
    directionMismatch: s.riskFlags.includes(DIRECTION_MISMATCH_FLAG),
    ctcOverBand: s.logisticsFlags.includes(CTC_CEILING_BLOCKER),
    missingMustHave: gaps.length > 0,
  });

  const inputHash = data.inputHash ?? null;
  const { saved, overrideKept, carriedOverride } = await db.transaction(async (tx) => {
    // Lock the application so a concurrent save of the same score waits here
    // and then sees this one's row.
    await tx
      .select({ id: applications.id })
      .from(applications)
      .where(and(eq(applications.id, application.id), eq(applications.orgId, orgId)))
      .for("update");
    const [latest] = await tx
      .select({
        inputHash: matchScores.inputHash,
        recruiterOverride: matchScores.recruiterOverride,
        overrideReason: matchScores.overrideReason,
      })
      .from(matchScores)
      .where(and(eq(matchScores.applicationId, application.id), eq(matchScores.orgId, orgId)))
      .orderBy(desc(matchScores.computedAt))
      .limit(1);
    if (inputHash && latest?.inputHash === inputHash)
      return { saved: false, overrideKept: false, carriedOverride: null };
    const carried = latest?.recruiterOverride ?? null;
    await tx.insert(matchScores).values({
      applicationId: application.id,
      orgId,
      inputHash,
      skillsScore: s.skillsScore,
      experienceScore: s.experienceScore,
      careerScore: s.careerScore,
      impactScore: s.impactScore,
      innovationScore: s.innovationScore,
      careerMetrics: s.careerMetrics,
      careerFlags: s.careerFlags,
      logisticsFlags: s.logisticsFlags,
      impactHighlights: s.impactHighlights,
      innovationSignals: s.innovationSignals,
      educationScore: s.educationScore,
      socialScore: s.socialScore,
      overallScore: s.overallScore,
      weights: s.weights,
      customScores: s.customScores ?? [],
      matchedSkills: s.matchedSkills,
      missingSkills: s.missingSkills,
      rationale: s.rationale ?? null,
      riskFlags,
      recommendation,
      model: cfg.model,
      // A recruiter's verdict outlives a re-score; the page asks for a review.
      recruiterOverride: carried,
      overrideReason: carried ? (latest?.overrideReason ?? null) : null,
      overrideKept: Boolean(carried),
    });
    return { saved: true, overrideKept: Boolean(carried), carriedOverride: carried };
  });

  if (data.socialSignals?.length) {
    await db
      .insert(socialProfiles)
      .values(
        data.socialSignals.map((signal) => ({
          candidateId: application.candidateId,
          orgId,
          provider: signal.provider,
          profileUrl: signal.profileUrl ?? null,
          handle: signal.handle ?? null,
          score: signal.score,
          signals: signal.signals,
          rationale: signal.rationale ?? null,
          status: signal.status,
          fetchedAt: new Date(),
        })),
      )
      .onConflictDoUpdate({
        target: [socialProfiles.candidateId, socialProfiles.provider],
        set: {
          profileUrl: sql`excluded.profile_url`,
          handle: sql`excluded.handle`,
          score: sql`excluded.score`,
          signals: sql`excluded.signals`,
          rationale: sql`excluded.rationale`,
          status: sql`excluded.status`,
          fetchedAt: sql`excluded.fetched_at`,
        },
      });
  }

  if (
    saved &&
    data.autoShortlist &&
    application.stage === "applied" &&
    recommendation === "select" &&
    // A recruiter's carried verdict ("reject" or "hold") outranks the new AI
    // recommendation: never shortlist, or e-mail, against it.
    (carriedOverride === null || carriedOverride === "select")
  ) {
    // Same shape as autoscore: write the stage, then journal the transition
    // (which enqueues background screening-kit preparation; an AI move never
    // e-mails the candidate — see stage-events.server.ts). The update only
    // applies while the application is still on "applied", so two saves at
    // once (or a recruiter moving it meanwhile) journal at most once.
    const now = new Date();
    const moved = await db
      .update(applications)
      .set({ stage: "shortlisted", lastActivityAt: now })
      .where(
        and(
          eq(applications.id, application.id),
          eq(applications.orgId, orgId),
          eq(applications.stage, "applied"),
        ),
      )
      .returning({ id: applications.id });
    if (!moved.length) return { ok: true, saved, overrideKept };
    const { recordStageTransition } = await import("./stage-events.server");
    await recordStageTransition({
      orgId,
      applicationId: application.id,
      fromStage: application.stage,
      toStage: "shortlisted",
      actor: "ai",
      reason: `Auto-shortlisted by matching score ${s.overallScore}/100`,
      source: "ai",
    });
  }

  return { ok: true, saved, overrideKept };
}

/**
 * Score one application of a bulk run and save the result on the server, all
 * inside the application's scoring claim: the browser only displays it. A
 * kept score that is already the one on record (`current`) is not saved again.
 */
export async function scoreAndSaveRow<T extends MatchWire>(
  orgId: string,
  applicationId: string,
  inputs: ScoreInputs,
  score: () => Promise<T>,
): Promise<
  | { busy: true }
  | { busy: false; run: Reused<T>; saved: boolean; overrideKept: boolean; saveError?: string }
> {
  const out = await withScoringClaim(orgId, applicationId, async () => {
    const run = await withScoreReuse(orgId, applicationId, inputs, score);
    if (run.current) return { run, saved: false, overrideKept: false };
    try {
      const saved = await persistMatchCore(
        orgId,
        persistDataFor(applicationId, run.value, run.fingerprint, { freshSocialOnly: true }),
      );
      return { run, saved: saved.saved, overrideKept: saved.overrideKept };
    } catch (e) {
      return {
        run,
        saved: false,
        overrideKept: false,
        saveError: e instanceof Error ? e.message : "Could not save the score",
      };
    }
  });
  return out.busy ? { busy: true } : { busy: false, ...out.value };
}

/**
 * The application belongs to this organisation (a claim is only taken on its
 * own rows) and, when a requisition is named, to that requisition — a row is
 * never scored against another role's JD and saved. Returns who the scoring is
 * about, for the AI ledger.
 */
export async function applicationSubject(
  orgId: string,
  applicationId: string,
  requisitionId?: string | null,
): Promise<{ applicationId: string; requisitionId: string; candidateId: string }> {
  const [a] = await db
    .select({
      applicationId: applications.id,
      requisitionId: applications.requisitionId,
      candidateId: applications.candidateId,
    })
    .from(applications)
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.orgId, orgId),
        ...(requisitionId ? [eq(applications.requisitionId, requisitionId)] : []),
      ),
    )
    .limit(1);
  if (!a) throw new Error("Application not found");
  return a;
}

/**
 * Run `fn` with its AI calls attributed to this application's role and
 * candidate, so matching-page scoring shows in per-role and per-candidate AI
 * cost like every other scoring path.
 */
export async function withApplicationSubject<T>(
  subject: { applicationId: string; requisitionId: string; candidateId: string },
  fn: () => Promise<T>,
): Promise<T> {
  const { withAiSubject } = await import("../server/agents/context");
  return withAiSubject(subject, fn);
}
