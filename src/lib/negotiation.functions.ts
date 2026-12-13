/**
 * Pay discussions: the candidate's private answer page and TA / HR's view of a
 * discussion (the call brief) and its outcome. Rules: src/lib/negotiation.server.ts.
 */
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";

import { assertRole, requireOrg, linkScope } from "./auth.middleware";
import { requireCapability } from "./capabilities.server";

/** What an AI pay call may explain (validated again in the request core). */
const CallBriefInput = z.object({
  fixedCtc: z.number().positive().max(500_000_000).nullable().optional(),
  variableCtc: z.number().positive().max(500_000_000).nullable().optional(),
  esop: z.string().trim().max(300).nullable().optional(),
  esopValue: z.number().positive().max(500_000_000).nullable().optional(),
  review: z.string().trim().max(300).nullable().optional(),
  benefits: z.string().trim().max(300).nullable().optional(),
  rationale: z.string().trim().max(300).nullable().optional(),
  reportsTo: z.string().trim().max(80).nullable().optional(),
  whyYou: z.array(z.string().trim().min(3).max(200)).max(3).optional(),
  whyJoin: z.array(z.string().trim().min(3).max(200)).max(3).optional(),
});

const Token = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) });

export const getNegotiationPage = createServerFn({ method: "GET" })
  .middleware([linkScope("negotiation")])
  .validator((d: unknown) => Token.parse(d))
  .handler(async ({ data }) => {
    const { publicNegotiationView } = await import("./negotiation.server");
    return publicNegotiationView(data.token);
  });

export const answerNegotiationPage = createServerFn({ method: "POST" })
  .middleware([linkScope("negotiation")])
  .validator((d: unknown) => Token.extend({ answer: z.unknown() }).parse(d))
  .handler(async ({ data }) => {
    const { answerNegotiation, AnswerInput } = await import("./negotiation.server");
    const parsed = AnswerInput.safeParse(data.answer);
    if (!parsed.success)
      throw new Error("Please choose an answer (and a figure, if you suggest one).");
    return answerNegotiation(data.token, parsed.data);
  });

/** The wire shape of one discussion with its brief (null when none). */
const negotiationView = createServerOnlyFn(async function negotiationView(
  orgId: string,
  applicationId: string,
) {
  const { latestNegotiation, negotiationCurrency } = await import("./negotiation.server");
  const n = await latestNegotiation(orgId, applicationId);
  if (!n) return null;
  return {
    id: n.id,
    // The role's pay currency: every figure of the discussion is in it.
    currency: await negotiationCurrency(orgId, applicationId),
    status: n.status,
    expectedCtc: n.expectedCtc == null ? null : Number(n.expectedCtc),
    ceiling: Number(n.ceiling),
    ceilingApprovedBy: n.ceilingApprovedBy,
    proposedCtc: Number(n.proposedCtc),
    levers: n.levers,
    talkTrack: n.talkTrack,
    message: n.message,
    answer: n.answer,
    outcome: n.outcome,
    dueAt: n.dueAt?.toISOString() ?? null,
    // The AI pay call (docs/negotiator-voice-agent.md): its one improved figure,
    // what it heard (pre-fills the confirm), its latest call and whether one may be arranged.
    callStepCtc: n.callStepCtc == null ? null : Number(n.callStepCtc),
    callBrief: n.callBrief ?? null,
    callOutcome: n.callOutcome ?? null,
    ...(await aiCallState(orgId, n.id)),
  };
});

const assertPayRole = createServerOnlyFn(async function assertPayRole(
  userId: string,
  orgId: string,
) {
  const { PAY_ROLES } = await import("./compensation.server");
  await assertRole(
    userId,
    orgId,
    [...PAY_ROLES],
    "Only TA, the HR head or the CBO can see a pay discussion.",
  );
});

/** One discussion with its brief, for TA / HR / CBO / owners only. */
export const getNegotiation = createServerFn({ method: "GET" })
  .middleware([requireOrg, requireCapability("recruiting.offers")])
  .validator((d: unknown) => z.object({ applicationId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertPayRole(context.userId, context.orgId);
    return negotiationView(context.orgId, data.applicationId);
  });

/**
 * Several applications' discussions in one round trip (the candidate page has
 * one section per application). Same checks as getNegotiation.
 */
export const getNegotiations = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("recruiting.offers")])
  .validator((d: unknown) =>
    z.object({ applicationIds: z.array(z.string().uuid()).min(1).max(50) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertPayRole(context.userId, context.orgId);
    const ids = [...new Set(data.applicationIds)];
    const views = await Promise.all(ids.map((id) => negotiationView(context.orgId, id)));
    return Object.fromEntries(ids.map((id, i) => [id, views[i] ?? null]));
  });

const aiCallState = createServerOnlyFn(async function aiCallState(
  orgId: string,
  negotiationId: string,
) {
  const { db } = await import("../server/db");
  const { screeningCalls } = await import("@db/schema");
  const { and, desc, eq } = await import("drizzle-orm");
  const [c] = await db
    .select({
      status: screeningCalls.status,
      endReason: screeningCalls.endReason,
      dueAt: screeningCalls.dueAt,
      attempt: screeningCalls.attempt,
    })
    .from(screeningCalls)
    .where(and(eq(screeningCalls.orgId, orgId), eq(screeningCalls.negotiationId, negotiationId)))
    .orderBy(desc(screeningCalls.createdAt))
    .limit(1);
  const { checkNegotiationCall } = await import("../server/voice/negotiation-request.server");
  const check = await checkNegotiationCall(orgId, negotiationId, { byPerson: true });
  return {
    aiCall: c
      ? {
          status: c.status,
          endReason: c.endReason,
          dueAt: c.dueAt?.toISOString() ?? null,
          attempt: c.attempt,
        }
      : null,
    aiCallBlocked: check.ok ? null : check.reason,
  };
});

/** TA / HR arrange an AI pay call, with at most one improved figure (≤ the ceiling). */
export const arrangeNegotiationCall = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("recruiting.offers")])
  .validator((d: unknown) =>
    z
      .object({
        negotiationId: z.string().uuid(),
        improvedCtc: z.number().positive().max(500_000_000).nullable(),
        brief: CallBriefInput.nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { PAY_ROLES } = await import("./compensation.server");
    await assertRole(
      context.userId,
      context.orgId,
      [...PAY_ROLES],
      "Only TA, the HR head or the CBO can arrange a pay call.",
    );
    const { requestNegotiationCall } = await import("../server/voice/negotiation-request.server");
    const r = await requestNegotiationCall({
      orgId: context.orgId,
      negotiationId: data.negotiationId,
      step: data.improvedCtc,
      brief: data.brief ?? null,
      requestedBy: context.userId,
      requestedRunId: null,
      actor: context.memberEmail,
      byPerson: true,
    });
    return { callId: r.callId, dueAt: r.dueAt.toISOString() };
  });

export const recordNegotiationCall = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("recruiting.offers")])
  .validator((d: unknown) =>
    z.object({ negotiationId: z.string().uuid(), outcome: z.unknown() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { recordNegotiationOutcome, OutcomeInput } = await import("./negotiation.server");
    const parsed = OutcomeInput.safeParse(data.outcome);
    if (!parsed.success)
      throw new Error("Enter the agreed figure, or say why no figure was agreed.");
    return recordNegotiationOutcome(
      { orgId: context.orgId, userId: context.userId, memberEmail: context.memberEmail },
      data.negotiationId,
      parsed.data,
    );
  });
