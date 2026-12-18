import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";

import { db } from "../server/db";
import {
  aiInterviews,
  applications,
  candidates,
  emailOutbox,
  evaluations,
  interviewConfirmations,
  interviews,
  orgMembers,
  panelists,
  organizations,
  requisitions,
} from "@db/schema";
import { assertRole, requireOrg, requirePanel } from "./auth.middleware";
import { requireCapability } from "./capabilities.server";
import { canMove, REASON_REQUIRED, STAGE_LABEL, type Stage } from "./lifecycle";
import { buildIcs } from "./ics";
import { meetingRefOf, type MeetingRef } from "./meeting-ref";

/* --------------------------------------------------------------- helpers */

function actorOf(context: { claims?: unknown; userId: string }) {
  const email = (context.claims as Record<string, unknown> | undefined)?.["email"];
  return typeof email === "string" ? email : context.userId;
}

/** Where a verdict at a given level should push the application next. */
export function nextStageFor(level: number, verdict: "select" | "hold" | "reject"): Stage {
  if (verdict === "reject") return "rejected";
  if (verdict === "hold") return "on_hold";
  return level >= 3 ? "offer_pending" : (`l${level + 1}` as Stage);
}

/**
 * What a completed round does to the candidate under the role's plan (null =
 * nothing moves; the hiring manager decides). A select before the final round
 * opens the next one; after the final round the hiring decision always comes
 * from the hiring manager under "recommend". Under "immediate" the round's
 * verdict moves the candidate as it used to.
 */
export function progressionFor(
  level: number,
  verdict: "select" | "hold" | "reject",
  final: number,
  policy: "recommend" | "immediate",
): Stage | null {
  if (verdict === "select")
    return level < final
      ? (`l${level + 1}` as Stage)
      : policy === "immediate"
        ? "offer_pending"
        : null;
  if (policy === "recommend") return null;
  return verdict === "reject" ? "rejected" : "on_hold";
}

const HR_CONTROLLED_TARGETS = new Set<Stage>([
  "offer_pending",
  "offer_released",
  "offer_accepted",
  "offer",
  "hired",
  "joined",
]);

/* ---------------------------------------------------- interviewer queue */

export type MyInterview = {
  id: string;
  application_id: string;
  candidate_id: string;
  candidate_name: string;
  requisition_title: string;
  level: number;
  scheduled_at: string | null;
  duration_mins: number;
  mode: string;
  agenda: string | null;
  teams_link: string | null;
  status: string;
  stage: Stage;
  submitted: boolean;
  /** This round's name and competencies from the role's interview plan. */
  round_name: string | null;
  competencies: string[];
  /** The round's rubric: weight (missing = 1) and what a 1, 3 and 5 look like. */
  weights: Record<string, number>;
  anchors: Record<string, { low: string; mid: string; high: string }>;
  /** Everyone on the panel (names or emails). */
  panel: string[];
  /** Everyone on the panel with their address; `me` is the signed-in interviewer. */
  panel_people: { name: string; email: string; me: boolean }[];
  /** Panel members who have not scored yet (when I have). */
  waiting_for: string[];
  /** I said I cannot make this booked round (a stand-in is being arranged). */
  i_cannot_make_it: boolean;
  /** My accepted confirmation link token: changing the time or scorecard uses it. */
  change_token: string | null;
};

/** Every interview assigned to the signed-in user, newest first. */
export const myInterviews = createServerFn({ method: "GET" })
  .middleware([requirePanel, requireCapability("recruiting.interviews")])
  .handler(async ({ context }): Promise<MyInterview[]> => {
    const email = actorOf(context).toLowerCase();

    const mine = await db
      .select({
        id: interviews.id,
        applicationId: interviews.applicationId,
        level: interviews.level,
        scheduledAt: interviews.scheduledAt,
        durationMins: interviews.durationMins,
        mode: interviews.mode,
        agenda: interviews.agenda,
        teamsLink: interviews.teamsLink,
        status: interviews.status,
        interviewer: interviews.interviewer,
        interviewerEmail: interviews.interviewerEmail,
        panel: interviews.panel,
        unavailable: interviews.unavailable,
      })
      .from(interviews)
      .where(
        and(
          eq(interviews.orgId, context.orgId),
          or(
            sql`lower(${interviews.interviewerEmail}) = ${email}`,
            sql`lower(${interviews.interviewer}) = ${email}`,
            sql`${interviews.panel} @> ${JSON.stringify([{ email }])}::jsonb`,
          ),
        ),
      )
      .orderBy(asc(interviews.scheduledAt));
    if (!mine.length) return [];

    const appIds = [...new Set(mine.map((r) => r.applicationId))];
    const tokens = await db
      .select({
        interviewId: interviewConfirmations.interviewId,
        token: interviewConfirmations.token,
      })
      .from(interviewConfirmations)
      .where(
        and(
          eq(interviewConfirmations.orgId, context.orgId),
          inArray(
            interviewConfirmations.interviewId,
            mine.map((r) => r.id),
          ),
          eq(interviewConfirmations.party, "panelist"),
          eq(interviewConfirmations.state, "accepted"),
          sql`lower(${interviewConfirmations.email}) = ${email}`,
        ),
      );
    const [apps, evals] = await Promise.all([
      db
        .select({
          id: applications.id,
          stage: applications.stage,
          candidateId: applications.candidateId,
          requisitionId: applications.requisitionId,
        })
        .from(applications)
        .where(and(eq(applications.orgId, context.orgId), inArray(applications.id, appIds))),
      db
        .select({
          interviewId: evaluations.interviewId,
          by: sql<string>`lower(coalesce(${evaluations.evaluatorEmail}, ${evaluations.evaluator}, ''))`,
        })
        .from(evaluations)
        .where(
          and(eq(evaluations.orgId, context.orgId), inArray(evaluations.applicationId, appIds)),
        ),
    ]);

    const candIds = [...new Set(apps.map((a) => a.candidateId))];
    const reqIds = [...new Set(apps.map((a) => a.requisitionId))];
    const [cands, reqs] = await Promise.all([
      db
        .select({ id: candidates.id, fullName: candidates.fullName })
        .from(candidates)
        .where(and(eq(candidates.orgId, context.orgId), inArray(candidates.id, candIds))),
      db
        .select({ id: requisitions.id, title: requisitions.title })
        .from(requisitions)
        .where(and(eq(requisitions.orgId, context.orgId), inArray(requisitions.id, reqIds))),
    ]);

    const { planFor } = await import("./interview-plan.server");
    const { roundOf } = await import("./interview-plan");
    const plans = new Map<string, Awaited<ReturnType<typeof planFor>>["plan"]>();
    for (const id of reqIds) plans.set(id, (await planFor(context.orgId, id)).plan);
    const scoredBy = (interviewId: string) =>
      evals.filter((e) => e.interviewId === interviewId).map((e) => e.by);

    return mine.map((r) => {
      const app = apps.find((a) => a.id === r.applicationId);
      const round = app ? roundOf(plans.get(app.requisitionId)!, r.level) : null;
      const members = [
        ...(r.interviewerEmail ? [{ name: r.interviewer, email: r.interviewerEmail }] : []),
        ...(r.panel ?? []),
      ];
      const by = scoredBy(r.id);
      return {
        id: r.id,
        application_id: r.applicationId,
        candidate_id: app?.candidateId ?? "",
        candidate_name: cands.find((c) => c.id === app?.candidateId)?.fullName ?? "Candidate",
        requisition_title: reqs.find((q) => q.id === app?.requisitionId)?.title ?? "Requisition",
        level: r.level,
        scheduled_at: r.scheduledAt ? r.scheduledAt.toISOString() : null,
        duration_mins: r.durationMins,
        mode: r.mode,
        agenda: r.agenda,
        teams_link: r.teamsLink,
        status: r.status,
        stage: (app?.stage ?? "shortlisted") as Stage,
        submitted: by.includes(email),
        round_name: round?.name ?? null,
        competencies: round?.competencies ?? [],
        weights: round?.weights ?? {},
        anchors: round?.anchors ?? {},
        panel: members.map((m) => m.name ?? m.email),
        panel_people: members.map((m) => ({
          name: m.name ?? m.email,
          email: m.email.toLowerCase(),
          me: m.email.toLowerCase() === email,
        })),
        waiting_for: members
          .filter((m) => !by.includes(m.email.toLowerCase()))
          .map((m) => m.name ?? m.email),
        i_cannot_make_it: (r.unavailable ?? []).some((u) => u.email === email),
        change_token: tokens.find((t) => t.interviewId === r.id)?.token ?? null,
      };
    });
  });

/* ------------------------------------------------------ scorecard submit */

const ScorecardInput = z.object({
  interviewId: z.string().uuid().optional().nullable(),
  applicationId: z.string().uuid(),
  level: z.number().min(1).max(3),
  focusArea: z.string().optional().nullable(),
  /**
   * Ignored when competencies are rated: the overall is then the weighted
   * average the server computes from the role's rubric. Only a legacy card
   * with no competencies uses it.
   */
  rating: z.number().min(1).max(5).optional(),
  verdict: z.enum(["select", "hold", "reject"]),
  comments: z.string().optional().nullable(),
  reason: z.string().optional().nullable(),
  competencies: z
    .array(z.object({ name: z.string().min(1), rating: z.number().min(1).max(5) }))
    .max(12)
    .default([]),
});

export type ScorecardResult = {
  ok: true;
  evaluationId: string;
  movedTo: Stage | null;
  blocked: string | null;
  nextInterviewCreated: boolean;
  /** Every interviewer on the round has scored it. */
  roundComplete: boolean;
  /** Interviewers still to score the round. */
  waitingFor: string[];
  /** Why nothing moved: the hiring manager decides. */
  decisionPending?: string;
  /** The silent panel agent's view against the panel's, when it had one. */
  panelCheck?: "agree" | "partial" | "disagree";
};

/**
 * Single sanctioned way to submit interview feedback: one immutable scorecard
 * per interviewer per round. A round completes when every interviewer on its
 * panel has submitted; only then does the candidate move — under the role's
 * plan (see progressionFor): a select before the final round opens the next
 * round; holds, rejects and the final decision go to the hiring manager unless
 * the plan says "immediate". The Evaluation agent hears about each completed
 * round.
 */
export const submitScorecardCore = createServerOnlyFn(async function submitScorecardCore(
  /** userId is null for an external panelist scoring through their private link. */
  ctx: { orgId: string; userId: string | null; email: string; actor: string; isOwner?: boolean },
  data: z.infer<typeof ScorecardInput>,
): Promise<ScorecardResult> {
  const actor = ctx.actor;
  const me = ctx.email.trim().toLowerCase();
  const now = new Date();

  const [app] = await db
    .select({
      id: applications.id,
      stage: applications.stage,
      requisitionId: applications.requisitionId,
    })
    .from(applications)
    .where(and(eq(applications.orgId, ctx.orgId), eq(applications.id, data.applicationId)))
    .limit(1);
  if (!app) throw new Error("Application not found");

  let round: {
    id: string;
    interviewerEmail: string | null;
    panel: { email: string }[];
    level: number;
  } | null = null;
  if (data.interviewId) {
    const [r] = await db
      .select({
        id: interviews.id,
        interviewerEmail: interviews.interviewerEmail,
        panel: interviews.panel,
        level: interviews.level,
        status: interviews.status,
        applicationId: interviews.applicationId,
        scheduledAt: interviews.scheduledAt,
      })
      .from(interviews)
      .where(and(eq(interviews.orgId, ctx.orgId), eq(interviews.id, data.interviewId)))
      .limit(1);
    if (!r || r.applicationId !== app.id) throw new Error("Interview round not found.");
    if (["cancelled", "no_show"].includes(r.status))
      throw new Error("This round did not take place, so it cannot be scored.");
    // A scorecard records what happened in the interview: not before it starts.
    if (r.scheduledAt && r.scheduledAt.getTime() > now.getTime()) {
      const { getOrgEmailSettings } = await import("./email-outbox.server");
      const { localWhen } = await import("./local-time");
      const tz = (await getOrgEmailSettings(ctx.orgId)).timezone;
      throw new Error(
        `This interview starts ${localWhen(r.scheduledAt, tz)} — scorecards open once it has started.`,
      );
    }
    const { emailsOf } = await import("./interview-plan.server");
    const panel = emailsOf(r);
    if (panel.length && !panel.includes(me)) {
      if (!ctx.userId) throw new Error("Only the interviewers on this round can score it.");
      await assertRole(
        ctx.userId,
        ctx.orgId,
        ["hr_head", "president_cbo"],
        "Only the interviewers on this round can score it.",
      );
    }
    const [existing] = await db
      .select({ id: evaluations.id })
      .from(evaluations)
      .where(
        and(
          eq(evaluations.orgId, ctx.orgId),
          eq(evaluations.interviewId, data.interviewId),
          sql`lower(coalesce(${evaluations.evaluatorEmail}, ${evaluations.evaluator})) = ${me}`,
        ),
      )
      .limit(1);
    if (existing) throw new Error("You have already scored this round — scorecards are final.");
    round = r;
  }
  if (data.verdict !== "select" && !data.reason?.trim() && !data.comments?.trim()) {
    throw new Error("A hold or reject needs a written reason.");
  }

  // One overall rule for every way of scoring: the weighted average of the
  // competency ratings under the role's rubric — never a client-sent number.
  let overall: number;
  if (data.competencies.length) {
    const { planFor } = await import("./interview-plan.server");
    const { overallRating, roundOf } = await import("./interview-plan");
    const planRound = app.requisitionId
      ? roundOf((await planFor(ctx.orgId, app.requisitionId)).plan, data.level)
      : null;
    if (planRound) {
      const asked = new Set(planRound.competencies.map((c) => c.toLowerCase()));
      const rated = new Set(data.competencies.map((c) => c.name.toLowerCase()));
      if (data.competencies.some((c) => !asked.has(c.name.toLowerCase())))
        throw new Error("Rate only the competencies this round's rubric lists.");
      if ([...asked].some((c) => !rated.has(c))) throw new Error("Rate every competency.");
    }
    overall = overallRating(data.competencies, planRound);
  } else if (data.rating) overall = data.rating;
  else throw new Error("Rate at least one competency.");

  const [evaluation] = await db
    .insert(evaluations)
    .values({
      applicationId: data.applicationId,
      orgId: ctx.orgId,
      interviewId: data.interviewId ?? null,
      level: data.level,
      evaluator: actor,
      evaluatorEmail: me,
      focusArea: data.focusArea?.trim() || null,
      rating: overall,
      recommendation: data.verdict,
      comments: [data.comments?.trim(), data.reason?.trim()].filter(Boolean).join("\n\n") || null,
      competencies: data.competencies,
      submittedBy: actor,
      submittedAt: now,
    })
    .returning({ id: evaluations.id });
  if (!evaluation) throw new Error("The scorecard could not be saved.");

  // Training data: an interviewer's verdict, set against the AI's match score.
  {
    const t = await import("../server/training/capture.server");
    await t.captureFeedback({
      orgId: ctx.orgId,
      source: "scorecard",
      label: data.verdict,
      rating: overall,
      reason: data.comments?.trim() || null,
      corrected: {
        level: data.level,
        competencies: data.competencies,
        focusArea: data.focusArea ?? null,
      },
      inferenceId: await t.latestInferenceFor({
        orgId: ctx.orgId,
        features: ["candidate_score"],
        applicationId: app.id,
      }),
      applicationId: app.id,
      requisitionId: app.requisitionId,
      actorUserId: ctx.userId ?? null,
    });
  }

  // Is the round complete (every interviewer on it scored)?
  const { progressOf } = await import("./interview-plan.server");
  const progress = await progressOf(ctx.orgId, app.id);
  const thisRound = round
    ? progress.rounds.find((r) => r.interviewId === round!.id)
    : progress.rounds.find((r) => r.level === data.level && r.complete);
  const complete = Boolean(thisRound?.complete);
  if (round && complete) {
    await db
      .update(interviews)
      .set({ status: "completed", completedAt: now })
      .where(and(eq(interviews.orgId, ctx.orgId), eq(interviews.id, round.id)));
  }
  if (!complete) {
    await db
      .update(applications)
      .set({ lastActivityAt: now })
      .where(and(eq(applications.orgId, ctx.orgId), eq(applications.id, app.id)));
    return {
      ok: true,
      evaluationId: evaluation.id,
      movedTo: null,
      blocked: null,
      nextInterviewCreated: false,
      roundComplete: false,
      waitingFor: thisRound?.missing ?? [],
    };
  }

  const verdict = thisRound!.verdict ?? data.verdict;
  // The silent panel agent's hidden view against the panel's (docs/silent-panel-agent-plan.md):
  // a disagreement holds the move for the HR head while the level's agent is on.
  const { panelCheck } = await import("../server/panel/review.server");
  const check = round ? await panelCheck(ctx.orgId, round.id, data.level, verdict) : null;
  // Tell the orchestrator: a switched-on Evaluation agent debriefs the round.
  {
    const { emitAgentEvent } = await import("../server/agents/events");
    await emitAgentEvent({
      orgId: ctx.orgId,
      type: "scorecard.submitted",
      subjectType: "requisition",
      subjectId: app.requisitionId,
      actorUserId: ctx.userId,
      payload: {
        applicationId: data.applicationId,
        level: data.level,
        verdict,
        roundComplete: true,
        finalRound: data.level >= progress.finalLevel,
        // "immediate": the round's verdict moves the candidate itself.
        policy: progress.plan.verdictPolicy,
        ...(check?.holdable ? { heldForPanelReview: true } : {}),
      },
    });
  }

  /* Progression under the plan, audited exactly like a manual stage move. */
  const from = app.stage as Stage;
  const planned = progressionFor(
    data.level,
    verdict,
    progress.finalLevel,
    progress.plan.verdictPolicy,
  );
  // Held only when something would move; otherwise the review is a note for the HR head.
  const held = Boolean(check?.holdable && planned);
  const target = held ? null : planned;
  let movedTo: Stage | null = null;
  let blocked: string | null = held
    ? `On hold for the HR head: the L${data.level} panel agent's independent view of the call disagrees with the panel.`
    : null;
  const reason = data.reason?.trim() || `L${data.level} verdict: ${verdict}`;
  // A scorecard sent through a private link (no account) never moves anyone
  // into the offer pipeline — the HR head does.
  const external = !ctx.userId && Boolean(target && HR_CONTROLLED_TARGETS.has(target));
  if (external)
    blocked =
      "Waiting for the HR head: a verdict sent through a private scorecard link cannot open an offer.";
  if (target && HR_CONTROLLED_TARGETS.has(target) && ctx.userId) {
    await assertRole(
      ctx.userId,
      ctx.orgId,
      ["hr_head", "president_cbo"],
      "Only the HR head or an owner can move a candidate into the offer pipeline.",
    );
  }
  if (target && !external && from !== target && canMove(from, target)) {
    await db
      .update(applications)
      .set({
        stage: target,
        stageReason: reason,
        stageNote: data.comments?.trim() || null,
        lastActivityAt: now,
      })
      .where(and(eq(applications.orgId, ctx.orgId), eq(applications.id, app.id)));
    const { recordStageTransition } = await import("./stage-events.server");
    await recordStageTransition({
      orgId: ctx.orgId,
      applicationId: app.id,
      fromStage: from,
      toStage: target,
      actor,
      reason,
      note: data.comments?.trim() || null,
    });
    movedTo = target;
  } else if (target && from !== target) {
    blocked = `${STAGE_LABEL[from]} → ${STAGE_LABEL[target]} is not an allowed transition — move the candidate manually.`;
  }
  await db
    .update(applications)
    .set({ lastActivityAt: now })
    .where(and(eq(applications.orgId, ctx.orgId), eq(applications.id, app.id)));

  if (round && check) {
    const { recordPanelCheck } = await import("../server/panel/review.server");
    await recordPanelCheck(
      { orgId: ctx.orgId, actor, actorUserId: ctx.userId },
      {
        interviewId: round.id,
        applicationId: app.id,
        requisitionId: app.requisitionId,
        level: data.level,
      },
      check,
      held,
      true,
    );
  }

  /* A select before the final round queues the next round so nothing stalls. */
  let nextInterviewCreated = false;
  if (verdict === "select" && data.level < progress.finalLevel && !held) {
    const nextLevel = data.level + 1;
    const [already] = await db
      .select({ id: interviews.id })
      .from(interviews)
      .where(
        and(
          eq(interviews.orgId, ctx.orgId),
          eq(interviews.applicationId, app.id),
          eq(interviews.level, nextLevel),
          sql`${interviews.status} not in ('cancelled','no_show')`,
        ),
      )
      .limit(1);
    if (!already) {
      await db.insert(interviews).values({
        applicationId: app.id,
        orgId: ctx.orgId,
        level: nextLevel,
        status: "pending_scheduling",
        scheduledAt: null,
      });
      nextInterviewCreated = true;
    }
  }

  return {
    ok: true,
    evaluationId: evaluation.id,
    movedTo,
    blocked,
    nextInterviewCreated,
    roundComplete: true,
    waitingFor: [],
    ...(check ? { panelCheck: check.outcome } : {}),
    ...(target === null && !held
      ? {
          decisionPending:
            verdict === "select"
              ? "Final round complete — the hiring manager makes the hiring decision."
              : `Round verdict ${verdict}: the hiring manager decides; the candidate stays where they are.`,
        }
      : {}),
  };
});

/**
 * The brief for one round the caller sits on: candidate profile, CV, the
 * round's focus and rubric, and (members only) match and screening highlights.
 * Refused unless the caller's email is on the round.
 */
export const myRoundBrief = createServerFn({ method: "GET" })
  .middleware([requirePanel, requireCapability("recruiting.interviews")])
  .validator((d: unknown) => z.object({ interviewId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const [r] = await db
      .select({
        interviewer: interviews.interviewer,
        interviewerEmail: interviews.interviewerEmail,
        panel: interviews.panel,
      })
      .from(interviews)
      .where(and(eq(interviews.id, data.interviewId), eq(interviews.orgId, context.orgId)))
      .limit(1);
    const { emailsOf } = await import("./interview-plan.server");
    const me = actorOf(context).toLowerCase();
    // Same membership test as myInterviews: interviewer, interviewer email or panel.
    if (!r || !(emailsOf(r).includes(me) || r.interviewer?.toLowerCase() === me))
      throw new Error("You are not on this interview's panel.");
    const { panelBrief } = await import("./panel-brief.server");
    const brief = await panelBrief(context.orgId, data.interviewId, { internal: true });
    if (!brief) throw new Error("Interview not found.");
    return brief;
  });

export const submitScorecard = createServerFn({ method: "POST" })
  .middleware([requirePanel, requireCapability("recruiting.interviews")])
  .validator((data: unknown) => ScorecardInput.parse(data))
  .handler(async ({ data, context }): Promise<ScorecardResult> =>
    submitScorecardCore(
      {
        orgId: context.orgId,
        userId: context.userId,
        email: actorOf(context),
        actor: actorOf(context),
      },
      data,
    ),
  );

/* ------------------------------------------------------- round outcomes */

const OutcomeInput = z.object({
  interviewId: z.string().uuid(),
  outcome: z.enum(["candidate_no_show", "interviewer_unavailable", "cancelled"]),
  note: z.string().trim().max(500).default(""),
  /** Interviewer unavailable: who on the round did not join (addresses on the round). */
  missed: z.array(z.string().trim().toLowerCase().email()).max(20).optional(),
});

/**
 * A round that did not happen: the candidate did not show, the interviewer
 * could not make it, or it was cancelled. Recorded on the round (audited);
 * nothing moves the candidate. The hiring desk thread is told, and the
 * Interview coordinator offers new times (event interview.missed).
 */
export const markInterviewOutcomeCore = createServerOnlyFn(async function markInterviewOutcomeCore(
  ctx: { orgId: string; userId: string; email: string },
  data: z.infer<typeof OutcomeInput>,
): Promise<{ ok: true }> {
  const r = await markInterviewOutcomeCoreImpl(ctx, data);
  const { touchRound } = await import("./round-negotiation.server");
  await touchRound(ctx.orgId, { interviewId: data.interviewId });
  return r;
});

async function markInterviewOutcomeCoreImpl(
  ctx: { orgId: string; userId: string; email: string },
  data: z.infer<typeof OutcomeInput>,
): Promise<{ ok: true }> {
  const [r] = await db
    .select({
      id: interviews.id,
      status: interviews.status,
      level: interviews.level,
      applicationId: interviews.applicationId,
      interviewerEmail: interviews.interviewerEmail,
      panel: interviews.panel,
      requisitionId: applications.requisitionId,
      candidateName: candidates.fullName,
    })
    .from(interviews)
    .innerJoin(applications, eq(applications.id, interviews.applicationId))
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .where(and(eq(interviews.orgId, ctx.orgId), eq(interviews.id, data.interviewId)))
    .limit(1);
  if (!r) throw new Error("Interview round not found.");
  if (!["scheduled", "rescheduled"].includes(r.status))
    throw new Error(
      `This round is ${r.status.replace("_", " ")}; only a booked round can be marked.`,
    );
  const { emailsOf } = await import("./interview-plan.server");
  if (!emailsOf(r).includes(ctx.email.toLowerCase()))
    await assertRole(
      ctx.userId,
      ctx.orgId,
      ["recruiter", "hiring_manager", "hr_head", "president_cbo"],
      "Only an interviewer on this round or the hiring team can mark it.",
    );
  let missed: string[] | undefined;
  if (data.outcome === "interviewer_unavailable" && data.missed) {
    const onRound = new Set(emailsOf(r).map((e) => e.toLowerCase()));
    if (!data.missed.length) throw new Error("Pick who did not join.");
    if (data.missed.some((e) => !onRound.has(e)))
      throw new Error("Only people on this round can be marked as not joining.");
    missed = [...new Set(data.missed)];
  }
  await recordMissedRound(
    ctx.orgId,
    r,
    data.outcome,
    data.note,
    { email: ctx.email, userId: ctx.userId },
    missed,
  );
  return { ok: true };
}

/**
 * Record a booked round that did not (or will not) happen, tell the hiring
 * desk, and have the Interview coordinator offer new times. When it was on our
 * side — the interviewer could not make it, or it was called off — the
 * candidate is told at once, with an apology, so nobody waits in an empty call.
 */
export async function recordMissedRound(
  orgId: string,
  r: {
    id: string;
    level: number;
    applicationId: string;
    requisitionId: string;
    candidateName: string | null;
  },
  outcome: "candidate_no_show" | "interviewer_unavailable" | "cancelled",
  note: string,
  actor: { email: string; userId: string | null },
  /** Who on the round did not join, when the person marking it said so. */
  missedEmails?: string[],
): Promise<void> {
  const status = outcome === "candidate_no_show" ? "no_show" : "cancelled";
  const label =
    outcome === "candidate_no_show"
      ? "the candidate did not join"
      : outcome === "interviewer_unavailable"
        ? "the interviewer could not make it"
        : "it was cancelled";
  await db
    .update(interviews)
    .set({ status, outcomeNote: [label, note].filter(Boolean).join(" — ") })
    .where(and(eq(interviews.orgId, orgId), eq(interviews.id, r.id)));
  const { writeAudit } = await import("../server/audit");
  await writeAudit({
    actor: actor.email,
    actorUserId: actor.userId,
    orgId,
    action: `interview.${status}`,
    entityType: "interview",
    entityId: r.id,
    detail: { outcome, note: note || null, level: r.level },
  });
  if (outcome !== "candidate_no_show") await apologiseToCandidate(orgId, r);
  const { closeRoundRequests } = await import("../server/agents/runtime.server");
  await closeRoundRequests(orgId, r.applicationId, r.level);
  // A panellist who did not join and gave no notice: warned, escalated to the
  // HR heads, and replaced by a stand-in before new times go to the candidate.
  const missed =
    outcome === "interviewer_unavailable"
      ? await (
          await import("./panel-no-show.server")
        ).handlePanelNoShow(orgId, r, actor.email, actor, missedEmails)
      : [];
  const { emitAgentEvent } = await import("../server/agents/events");
  await emitAgentEvent({
    orgId,
    type: "interview.missed",
    subjectType: "application",
    subjectId: r.applicationId,
    actorUserId: actor.userId,
    payload: {
      requisitionId: r.requisitionId,
      level: r.level,
      outcome,
      ...(missed.length
        ? { noShows: missed.map((m) => ({ memberId: m.memberId, name: m.name })) }
        : {}),
    },
  });
  try {
    const desk = await import("../server/desk/desk.server");
    const conv = await desk.conversationForRequisition(orgId, r.requisitionId);
    if (conv)
      await desk.postMessage(conv, {
        role: "desk",
        applicationId: r.applicationId,
        body: `${r.candidateName}'s L${r.level} interview did not happen: ${label}${note ? ` ("${note}")` : ""}.${outcome === "candidate_no_show" ? "" : " The candidate was told, with an apology."}${missed.length ? ` Panel no-show: ${missed.map((m) => m.name).join(", ")} did not join and gave no notice — each was warned and the HR head was told. The Interview coordinator proposes a stand-in for each before offering new times.` : " Nothing about the candidate changed; the Interview coordinator offers new times when it is on."}`,
      });
  } catch {
    /* the thread is a courtesy; the audit trail has the record */
  }
}

/** The candidate is told the round is moving, with an apology; new times follow. */
async function apologiseToCandidate(
  orgId: string,
  r: { id: string; level: number; applicationId: string },
): Promise<void> {
  const [c] = await db
    .select({
      email: candidates.email,
      name: candidates.fullName,
      jobTitle: requisitions.title,
      orgName: organizations.name,
      scheduledAt: interviews.scheduledAt,
    })
    .from(applications)
    .innerJoin(
      interviews,
      and(eq(interviews.applicationId, applications.id), eq(interviews.id, r.id)),
    )
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(requisitions, eq(requisitions.id, applications.requisitionId))
    .innerJoin(organizations, eq(organizations.id, applications.orgId))
    .where(and(eq(applications.orgId, orgId), eq(applications.id, r.applicationId)))
    .limit(1);
  if (!c?.email) return;
  const { enqueueEmail } = await import("./email-outbox.server");
  await enqueueEmail({
    orgId,
    // An interview e-mail (not a stage update: a later one must not replace it).
    kind: "interview_reminder",
    templateName: "stage_update",
    toEmail: c.email,
    applicationId: r.applicationId,
    idempotencyKey: `interview-moved:${r.id}`,
    essential: true,
    templateData: {
      candidateName: c.name?.split(" ")[0] ?? undefined,
      orgName: c.orgName,
      jobTitle: c.jobTitle,
      stageHeading: `Your L${r.level} interview is being moved`,
      stageBody:
        c.scheduledAt && c.scheduledAt.getTime() <= Date.now()
          ? "We are sorry — your interviewer could not join at the booked time, and you were left waiting. That should not have happened. We will send you new times shortly."
          : "We are sorry — your interviewer cannot make the booked time, so this interview will not go ahead as planned. Please do not wait in the meeting. We will send you new times shortly.",
    },
  });
}

export const markInterviewOutcome = createServerFn({ method: "POST" })
  .middleware([requirePanel, requireCapability("recruiting.interviews")])
  .validator((data: unknown) => OutcomeInput.parse(data))
  .handler(async ({ data, context }) =>
    markInterviewOutcomeCore(
      { orgId: context.orgId, userId: context.userId, email: actorOf(context) },
      data,
    ),
  );

/* --------------------------------------------- an interviewer can't make it */

const UnavailableInput = z.object({
  interviewId: z.string().uuid(),
  note: z.string().trim().max(500).default(""),
});

/**
 * An interviewer on a booked round says, before it starts, that they cannot
 * make it (docs/interview-panel-plan.md, P3). The booking stands for now — the
 * candidate is not disturbed; the hiring desk thread is told, and the
 * Interview coordinator proposes a stand-in for a person to approve.
 */
export const interviewerUnavailableCore = createServerOnlyFn(
  async function interviewerUnavailableCore(
    ctx: { orgId: string; userId: string; email: string },
    data: z.infer<typeof UnavailableInput>,
  ): Promise<{ ok: true }> {
    const me = ctx.email.trim().toLowerCase();
    const [r] = await db
      .select({
        id: interviews.id,
        status: interviews.status,
        level: interviews.level,
        scheduledAt: interviews.scheduledAt,
        applicationId: interviews.applicationId,
        interviewerEmail: interviews.interviewerEmail,
        panel: interviews.panel,
        unavailable: interviews.unavailable,
        requisitionId: applications.requisitionId,
        candidateName: candidates.fullName,
      })
      .from(interviews)
      .innerJoin(applications, eq(applications.id, interviews.applicationId))
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .where(and(eq(interviews.orgId, ctx.orgId), eq(interviews.id, data.interviewId)))
      .limit(1);
    if (!r) throw new Error("Interview round not found.");
    const { emailsOf } = await import("./interview-plan.server");
    if (!emailsOf(r).includes(me))
      throw new Error("Only an interviewer on this round can say this.");
    if (!["scheduled", "rescheduled"].includes(r.status) || !r.scheduledAt)
      throw new Error("Only a booked round can be changed.");
    if (r.scheduledAt.getTime() <= Date.now())
      throw new Error('This interview has already started — use "Didn\'t happen?" instead.');
    if ((r.unavailable ?? []).some((u) => u.email === me))
      throw new Error("You have already said you cannot make it; a stand-in is being arranged.");
    const [member] = await db
      .select({
        id: orgMembers.id,
        name: sql<string>`coalesce(nullif(${orgMembers.fullName}, ''), ${orgMembers.email})`,
      })
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, ctx.orgId), sql`lower(${orgMembers.email}) = ${me}`))
      .limit(1);
    await db
      .update(interviews)
      .set({
        unavailable: [
          ...(r.unavailable ?? []),
          { email: me, note: data.note || null, at: new Date().toISOString() },
        ],
      })
      .where(and(eq(interviews.orgId, ctx.orgId), eq(interviews.id, r.id)));
    const { writeAudit } = await import("../server/audit");
    await writeAudit({
      actor: ctx.email,
      actorUserId: ctx.userId,
      orgId: ctx.orgId,
      action: "interview.interviewer_unavailable",
      entityType: "interview",
      entityId: r.id,
      detail: { level: r.level, note: data.note || null },
    });
    const { getOrgEmailSettings } = await import("./email-outbox.server");
    const { localWhen } = await import("./local-time");
    const when = localWhen(r.scheduledAt, (await getOrgEmailSettings(ctx.orgId)).timezone);
    const name = member?.name ?? ctx.email;
    const { emitAgentEvent } = await import("../server/agents/events");
    await emitAgentEvent({
      orgId: ctx.orgId,
      type: "interview.panellist_unavailable",
      subjectType: "application",
      subjectId: r.applicationId,
      actorUserId: ctx.userId,
      payload: {
        requisitionId: r.requisitionId,
        level: r.level,
        interviewId: r.id,
        memberId: member?.id ?? null,
        name,
        when,
      },
    });
    try {
      const desk = await import("../server/desk/desk.server");
      const conv = await desk.conversationForRequisition(ctx.orgId, r.requisitionId);
      if (conv)
        await desk.postMessage(conv, {
          role: "desk",
          applicationId: r.applicationId,
          body: `${name} cannot make ${r.candidateName}'s L${r.level} interview on ${when}${data.note ? ` ("${data.note}")` : ""}. The booking stands for now; the Interview coordinator proposes a stand-in for you to approve.`,
        });
    } catch {
      /* the thread is a courtesy; the audit trail has the record */
    }
    return { ok: true };
  },
);

export const interviewerUnavailable = createServerFn({ method: "POST" })
  .middleware([requirePanel, requireCapability("recruiting.interviews")])
  .validator((data: unknown) => UnavailableInput.parse(data))
  .handler(async ({ data, context }) =>
    interviewerUnavailableCore(
      { orgId: context.orgId, userId: context.userId, email: actorOf(context) },
      data,
    ),
  );

/* ------------------------------------------------------------- scheduling */

export const ScheduleInput = z.object({
  applicationId: z.string().uuid(),
  level: z.number().min(1).max(3),
  interviewer: z.string().optional().nullable(),
  interviewerEmail: z.string().email().optional().nullable(),
  scheduledAt: z.string().min(1),
  durationMins: z.number().min(15).max(240).default(60),
  mode: z.enum(["online", "onsite", "phone"]).default("online"),
  meetingLink: z.string().optional().nullable(),
  agenda: z.string().optional().nullable(),
  interviewId: z.string().uuid().optional().nullable(),
  /** Required when re-scheduling an existing round, so the change is auditable. */
  rescheduleReason: z.string().optional().nullable(),
  /** Recruiter-confirmed candidate email; written back to the candidate record. */
  candidateEmail: z.string().email().optional().nullable(),
  /** Further interviewers on the panel (active members), besides `interviewerEmail`. */
  panel: z
    .array(z.object({ name: z.string().optional().nullable(), email: z.string().email() }))
    .max(2)
    .default([]),
});

/** Create or re-schedule a round and park the application on that interview stage. */
/**
 * Create or re-schedule a round, park the application on that interview stage
 * and queue the candidate's invite. Shared by the Interviews page and the
 * Interview coordinator agent (`actor` is the label written to stage events).
 */
export type ScheduleData = Omit<z.infer<typeof ScheduleInput>, "panel"> & {
  panel?: { name?: string | null | undefined; email: string }[];
};

export const scheduleInterviewCore = createServerOnlyFn(async function scheduleInterviewCore(
  /**
   * moveBooked: a round already booked at this level is moved to the new time
   * (the candidate picking from an offer) instead of refused.
   */
  ctx: { orgId: string; actor: string; moveBooked?: boolean },
  data: ScheduleData,
): Promise<Awaited<ReturnType<typeof scheduleInterviewCoreImpl>>> {
  const r = await scheduleInterviewCoreImpl(ctx, data);
  // One source of truth per round: booked or moved, every other open offer for
  // this round closes (the candidate's own pick has already claimed its offer).
  const { closeOffersForRound } = await import("./slot-offers.server");
  await closeOffersForRound(ctx.orgId, data.applicationId, data.level);
  const { touchRound } = await import("./round-negotiation.server");
  await touchRound(ctx.orgId, { applicationId: data.applicationId, level: data.level });
  return r;
});

async function scheduleInterviewCoreImpl(
  ctx: { orgId: string; actor: string; moveBooked?: boolean },
  data: ScheduleData,
) {
  const actor = ctx.actor;
  const now = new Date();
  const scheduledAt = new Date(data.scheduledAt);
  if (Number.isNaN(scheduledAt.getTime())) {
    throw new Error("Choose a valid interview date and time.");
  }
  const row = {
    applicationId: data.applicationId,
    level: data.level,
    interviewer: data.interviewer?.trim() || null,
    interviewerEmail: data.interviewerEmail?.trim().toLowerCase() || null,
    scheduledAt,
    durationMins: data.durationMins,
    mode: data.mode,
    teamsLink: data.meetingLink?.trim() || null,
    // The provider's reference for the meeting, read from the link (never from the client).
    meetingProvider: null as MeetingRef["meetingProvider"] | null,
    meetingExternalId: null as string | null,
    ...(data.mode === "online" ? meetingRefOf(data.meetingLink) : null),
    agenda: data.agenda?.trim() || null,
    status: "scheduled",
    panel: await panelOf(ctx.orgId, data.interviewerEmail ?? null, data.panel ?? []),
  };

  const { recordStageTransition } = await import("./stage-events.server");

  const [app] = await db
    .select({
      id: applications.id,
      stage: applications.stage,
      candidateId: applications.candidateId,
    })
    .from(applications)
    .where(and(eq(applications.orgId, ctx.orgId), eq(applications.id, data.applicationId)))
    .limit(1);
  if (!app) throw new Error("Application not found in your organisation.");

  /* Candidate email is the invite address: confirm it before the round exists. */
  let candidateEmail: string | null = null;
  let candidateName: string | null = null;
  {
    const [cand] = await db
      .select({ id: candidates.id, email: candidates.email, fullName: candidates.fullName })
      .from(candidates)
      .where(and(eq(candidates.orgId, ctx.orgId), eq(candidates.id, app.candidateId)))
      .limit(1);
    candidateEmail = cand?.email ?? null;
    candidateName = cand?.fullName ?? null;
    const typed = data.candidateEmail?.trim().toLowerCase() || null;
    if (typed && typed !== (candidateEmail ?? "").toLowerCase()) {
      await db
        .update(candidates)
        .set({ email: typed })
        .where(and(eq(candidates.orgId, ctx.orgId), eq(candidates.id, app.candidateId)));
      candidateEmail = typed;
    }
  }
  if (!candidateEmail) {
    throw new Error(
      "This candidate has no email on file — add one before scheduling, or the invite cannot be sent.",
    );
  }

  let rescheduled = false;
  let interviewId: string | null = data.interviewId ?? null;
  if (data.interviewId) {
    const reason = data.rescheduleReason?.trim();
    if (!reason)
      throw new Error("Give a reason for the re-schedule — it is written to the audit trail.");
    const [previous] = await db
      .select({ scheduledAt: interviews.scheduledAt })
      .from(interviews)
      .where(and(eq(interviews.orgId, ctx.orgId), eq(interviews.id, data.interviewId)))
      .limit(1);
    await db
      .update(interviews)
      .set({ ...row, status: "rescheduled" })
      .where(and(eq(interviews.orgId, ctx.orgId), eq(interviews.id, data.interviewId)));
    rescheduled = true;

    {
      const wasAt = previous?.scheduledAt ? previous.scheduledAt.toISOString() : "unscheduled";
      await recordStageTransition({
        orgId: ctx.orgId,
        applicationId: app.id,
        fromStage: app.stage as Stage,
        toStage: app.stage as Stage,
        actor,
        reason: `L${data.level} re-scheduled: ${reason}`,
        note: `${wasAt} → ${scheduledAt.toISOString()}`,
        cause: "interview_scheduled",
      });
    }
  } else {
    // One live round per application and level: the placeholder a passed round
    // left ("pending scheduling") is filled, never shadowed by a second row; a
    // round already booked is re-scheduled, not booked twice.
    const [open] = await db
      .select({ id: interviews.id, status: interviews.status })
      .from(interviews)
      .where(
        and(
          eq(interviews.orgId, ctx.orgId),
          eq(interviews.applicationId, app.id),
          eq(interviews.level, data.level),
          inArray(interviews.status, ["pending_scheduling", "scheduled", "rescheduled"]),
        ),
      )
      .limit(1);
    if (open && open.status !== "pending_scheduling" && ctx.moveBooked)
      return scheduleInterviewCoreImpl(ctx, {
        ...data,
        interviewId: open.id,
        rescheduleReason:
          data.rescheduleReason?.trim() || `${actor}: moved to the newly chosen time`,
      });
    if (open && open.status !== "pending_scheduling")
      throw new Error(
        `L${data.level} is already booked for this candidate — re-schedule that round instead of booking it again.`,
      );
    if (open) {
      await db
        .update(interviews)
        .set({ ...row })
        .where(and(eq(interviews.orgId, ctx.orgId), eq(interviews.id, open.id)));
      interviewId = open.id;
    } else {
      const [created] = await db
        .insert(interviews)
        .values({ ...row, orgId: ctx.orgId })
        .returning({ id: interviews.id });
      interviewId = created?.id ?? null;
    }
  }

  /* The silent panel agent: transcription switched on (or off) for this round's call. */
  if (interviewId) {
    try {
      const { syncRoundTranscription } = await import("../server/panel/transcripts.server");
      await syncRoundTranscription(ctx.orgId, interviewId);
    } catch {
      /* best-effort: the round is booked either way */
    }
  }

  const target = `l${data.level}` as Stage;
  if (app.stage !== target && canMove(app.stage as Stage, target)) {
    await db
      .update(applications)
      .set({ stage: target, stageReason: `L${data.level} scheduled`, lastActivityAt: now })
      .where(and(eq(applications.orgId, ctx.orgId), eq(applications.id, app.id)));
    await recordStageTransition({
      orgId: ctx.orgId,
      applicationId: app.id,
      fromStage: app.stage as Stage,
      toStage: target,
      actor,
      reason: `L${data.level} interview scheduled`,
      cause: "interview_scheduled",
    });
  } else {
    await db
      .update(applications)
      .set({ lastActivityAt: now })
      .where(and(eq(applications.orgId, ctx.orgId), eq(applications.id, app.id)));
    if (!rescheduled) {
      await recordStageTransition({
        orgId: ctx.orgId,
        applicationId: app.id,
        fromStage: app.stage as Stage,
        toStage: app.stage as Stage,
        actor,
        reason: `L${data.level} interview scheduled`,
        note: scheduledAt.toISOString(),
        cause: "interview_scheduled",
      });
    }
  }

  /* Confirmations: the candidate's invite waits until every panelist accepts;
   * on a round a person booked it then asks the candidate to confirm. A time the
   * candidate picked is theirs already (interview-confirmations.server.ts). */
  const panelPeople = [
    ...(row.interviewerEmail ? [{ name: row.interviewer, email: row.interviewerEmail }] : []),
    ...row.panel,
  ];
  const confirmations = await import("./interview-confirmations.server");
  const picked = confirmations.candidatePicked(actor);
  // Held until every panelist has said yes — a time the candidate picked too: a
  // time from the offer the panel accepted is released at once (below); an
  // alternate they never saw waits for their yes, never for their silence.
  const holdInvite = panelPeople.length > 0;
  let candidateToken: string | null = null;
  if (interviewId) {
    try {
      await confirmations.supersedeForInterview(ctx.orgId, interviewId, scheduledAt);
      candidateToken = await confirmations.candidateConfirmation(
        ctx.orgId,
        interviewId,
        scheduledAt,
        { name: candidateName, email: candidateEmail },
        picked ? "accepted" : "pending",
      );
    } catch {
      /* best-effort: without a row the invite simply goes out as before */
    }
  }

  /* Invite email with calendar attachment — best-effort, both create and
   * reschedule. The .ics UID is the interview id so reschedules update the
   * same calendar entry. */
  try {
    const { enqueueEmail, formatInOrgTZ, getOrgEmailSettings } =
      await import("./email-outbox.server");
    const [ctxRow] = await db
      .select({ jobTitle: requisitions.title, orgName: organizations.name })
      .from(applications)
      .innerJoin(requisitions, eq(applications.requisitionId, requisitions.id))
      .innerJoin(organizations, eq(applications.orgId, organizations.id))
      .where(eq(applications.id, app.id))
      .limit(1);
    if (interviewId) {
      const roundLabel = `L${data.level} interview`;
      const whereText = data.meetingLink?.trim() || null;
      const modeLabel =
        data.mode === "online" ? "Online" : data.mode === "onsite" ? "Onsite" : "Phone";
      // Who it is with, never who (staff are confidential): the hiring team or a panel of N.
      const { interviewWith } = await import("./interview-with");
      const withText = interviewWith(
        (data.interviewerEmail?.trim() || data.interviewer?.trim() ? 1 : 0) +
          (data.panel?.length ?? 0),
      );
      const ics = buildIcs({
        uid: `interview-${interviewId}@atsiq`,
        title: `${roundLabel}: ${ctxRow?.jobTitle ?? "Role"}${
          ctxRow?.orgName ? ` (${ctxRow.orgName})` : ""
        }`,
        description:
          [`With: ${withText}`, data.agenda?.trim() || null].filter(Boolean).join("\n") || null,
        location: whereText ?? (data.mode === "onsite" ? (ctxRow?.orgName ?? null) : null),
        startsAt: scheduledAt.toISOString(),
        durationMins: data.durationMins,
        attendees: [candidateEmail],
      });
      const templateData: Record<string, string | undefined> = {
        candidateName: candidateName ?? undefined,
        orgName: ctxRow?.orgName,
        jobTitle: ctxRow?.jobTitle,
        roundLabel,
        scheduledAtText: formatInOrgTZ(
          scheduledAt,
          (await getOrgEmailSettings(ctx.orgId)).timezone,
        ),
        durationMins: String(data.durationMins),
        modeLabel,
      };
      if (whereText) templateData["whereText"] = whereText;
      templateData["withText"] = withText;
      // The candidate is told the call is transcribed, and how to say no.
      const [tx] = await db
        .select({ transcription: interviews.transcription })
        .from(interviews)
        .where(and(eq(interviews.orgId, ctx.orgId), eq(interviews.id, interviewId)))
        .limit(1);
      if (tx?.transcription === "requested") templateData["transcribed"] = "yes";
      if (data.agenda?.trim()) templateData["agenda"] = data.agenda.trim();
      // Already told another time for this round? Say sorry and name it.
      const [told] = await db
        .select({ data: emailOutbox.templateData })
        .from(emailOutbox)
        .where(
          and(
            eq(emailOutbox.orgId, ctx.orgId),
            eq(emailOutbox.applicationId, app.id),
            eq(emailOutbox.kind, "interview_invite"),
            eq(emailOutbox.status, "sent"),
            sql`${emailOutbox.templateData}->>'roundLabel' = ${roundLabel}`,
          ),
        )
        .orderBy(desc(emailOutbox.sentAt))
        .limit(1);
      const before = (told?.data as Record<string, unknown> | undefined)?.["scheduledAtText"];
      if (typeof before === "string" && before !== templateData["scheduledAtText"])
        templateData["previousText"] = before;
      if (candidateToken && !picked)
        templateData["confirmUrl"] =
          `${(await import("../server/env")).env.PUBLIC_SITE_URL.replace(/\/$/, "")}/confirm/${candidateToken}`;
      await enqueueEmail({
        orgId: ctx.orgId,
        kind: "interview_invite",
        hold: holdInvite && Boolean(candidateToken),
        templateName: "interview_invite",
        toEmail: candidateEmail,
        applicationId: app.id,
        templateData,
        attachments: [
          {
            filename: `interview-l${data.level}.ics`,
            contentBase64: Buffer.from(ics, "utf8").toString("base64"),
            contentType: "text/calendar",
          },
        ],
        // Each booking is its own invite: going back to an earlier time sends it again.
        idempotencyKey: `interview-invite:${interviewId}:${scheduledAt.toISOString()}${candidateToken ? `:${candidateToken.slice(0, 12)}` : ""}`,
      });
    }
  } catch {
    /* best-effort: scheduling must succeed even if the invite cannot be queued */
  }

  /* Every interviewer's own invite and brief — best-effort too. */
  if (interviewId) {
    const members = panelPeople;
    for (const m of members) {
      try {
        const { sendInterviewerBrief } = await import("./interviewer-brief.server");
        await sendInterviewerBrief(ctx.orgId, {
          interviewId,
          applicationId: app.id,
          candidateId: app.candidateId,
          level: data.level,
          interviewerName: m.name,
          interviewerEmail: m.email,
          scheduledAt,
          durationMins: data.durationMins,
          mode: data.mode,
          meetingLink: row.teamsLink,
          agenda: row.agenda,
          panelNames: members.map((x) => x.name ?? x.email),
          bookedBy: actor,
        });
      } catch {
        /* the round stands even if a brief cannot be queued */
      }
    }
    // Everyone already agreed this time (e.g. on the offered times): send it now.
    try {
      await confirmations.releaseIfAgreed(ctx.orgId, interviewId);
    } catch {
      /* the team can release it from the Interviews page */
    }
  }

  return { ok: true as const, rescheduled, candidateEmail, interviewId };
}

export const scheduleInterview = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("recruiting.interviews")])
  .validator((data: unknown) => ScheduleInput.parse(data))
  .handler(async ({ data, context }) =>
    scheduleInterviewCore({ orgId: context.orgId, actor: actorOf(context) }, data),
  );

/* ------------------------------------------------------ AI screening filing */

const AiScreenSaveInput = z.object({
  applicationId: z.string().uuid(),
  jdMatchScore: z.number().int(),
  skillsetScore: z.number().int(),
  transcript: z.array(z.object({ question: z.string(), expected_signal: z.string() })),
  summary: z.string(),
});

/**
 * File a completed AI screening interview against an org-owned application and
 * park the application on "ai_screened". The legacy client never surfaced
 * failures of that stage bump, so it stays best-effort.
 */
export const saveAiInterview = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("recruiting.interviews")])
  .validator((data: unknown) => AiScreenSaveInput.parse(data))
  .handler(async ({ data, context }) => {
    const [application] = await db
      .select({ id: applications.id, stage: applications.stage })
      .from(applications)
      .where(and(eq(applications.orgId, context.orgId), eq(applications.id, data.applicationId)))
      .limit(1);
    if (!application) throw new Error("Application not found");

    await db.insert(aiInterviews).values({
      applicationId: data.applicationId,
      orgId: context.orgId,
      jdMatchScore: data.jdMatchScore,
      skillsetScore: data.skillsetScore,
      transcript: data.transcript,
      summary: data.summary,
    });

    const from = application.stage as Stage;
    if (from !== "ai_screened") {
      if (!canMove(from, "ai_screened")) {
        throw new Error(
          `${STAGE_LABEL[from]} → ${STAGE_LABEL.ai_screened} is not an allowed transition.`,
        );
      }
      const now = new Date();
      await db
        .update(applications)
        .set({ stage: "ai_screened", lastActivityAt: now, stageReason: "AI screening completed" })
        .where(and(eq(applications.orgId, context.orgId), eq(applications.id, data.applicationId)));
      const { recordStageTransition } = await import("./stage-events.server");
      await recordStageTransition({
        orgId: context.orgId,
        applicationId: application.id,
        fromStage: from,
        toStage: "ai_screened",
        actor: actorOf(context),
        reason: "AI screening completed",
      });
    }
    return { ok: true as const };
  });

/**
 * Validate further panel members: active members of the organisation or active
 * entries of its panel directory (internal or external), no repeats.
 */
const panelOf = createServerOnlyFn(async function panelOf(
  orgId: string,
  primary: string | null,
  panel: { name?: string | null | undefined; email: string }[],
): Promise<{ name: string | null; email: string }[]> {
  const wanted = panel
    .map((p) => p.email.trim().toLowerCase())
    .filter((e, i, all) => e && e !== (primary ?? "").toLowerCase() && all.indexOf(e) === i);
  if (!wanted.length) return [];
  const rows = await db
    .select({ name: orgMembers.fullName, email: orgMembers.email })
    .from(orgMembers)
    .where(
      and(
        eq(orgMembers.orgId, orgId),
        eq(orgMembers.status, "active"),
        inArray(sql`lower(${orgMembers.email})`, wanted),
      ),
    );
  const directory = await db
    .select({ name: panelists.fullName, email: panelists.email })
    .from(panelists)
    .where(
      and(
        eq(panelists.orgId, orgId),
        eq(panelists.active, true),
        inArray(sql`lower(${panelists.email})`, wanted),
      ),
    );
  const found: { name: string | null; email: string }[] = [];
  for (const r of [...rows, ...directory]) {
    const email = r.email.toLowerCase();
    if (!found.some((f) => f.email === email)) found.push({ name: r.name ?? null, email });
  }
  const unknown = wanted.filter((e) => !found.some((f) => f.email === e));
  if (unknown.length)
    throw new Error(
      `Panel members must be active members of the organisation or in its panel directory: ${unknown.join(", ")}.`,
    );
  return found;
});
