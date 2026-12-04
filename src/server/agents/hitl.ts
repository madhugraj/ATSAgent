/**
 * Human-in-the-loop tools every agent has (docs/agentic-plan.md §5): ask a
 * person, request a human decision, hand off. Part of every manifest hash.
 */
import { z } from "zod";

const ROLES = [
  "recruiter",
  "hiring_manager",
  "department_head",
  "hr_head",
  "president_cbo",
] as const;

export const HITL_TOOLS = {
  ask_human: {
    description:
      "Ask a person a clarifying question when you cannot proceed safely without their answer. The run pauses until they reply.",
    input: z.object({
      question: z.string().min(1).max(2000),
      assignee_role: z.enum(ROLES).optional(),
    }),
  },
  request_approval: {
    description:
      "Ask the responsible approver for a decision that only a person may make (requisition, JD or offer approval, offer release, rejection, screening decision, hiring decision, organisation profile approval). Explain what you prepared and why. The run pauses until they decide.",
    input: z.object({
      title: z.string().min(1).max(200),
      summary: z.string().min(1).max(4000),
      assignee_role: z.enum(ROLES),
      subject: z
        .union([
          z.object({ type: z.enum(["requisition", "jd", "offer"]), id: z.string().uuid() }),
          z.object({ type: z.literal("offer_release"), offerId: z.string().uuid() }),
          z.object({
            type: z.literal("document_validation"),
            applicationId: z.string().uuid(),
            documentIds: z.array(z.string().uuid()).min(1).max(20),
          }),
          z.object({
            type: z.literal("hiring_decision"),
            applicationId: z.string().uuid(),
            recommendation: z.enum(["select", "hold", "reject"]),
            rationale: z.string().min(10).max(2000),
          }),
          z.object({
            type: z.literal("screening_decision"),
            applicationId: z.string().uuid(),
            recommendation: z.enum(["proceed", "hold"]),
            rationale: z.string().min(10).max(2000),
          }),
          z.object({
            type: z.literal("rejection"),
            items: z
              .array(
                z.object({
                  applicationId: z.string().uuid(),
                  reason: z.string().min(3).max(500),
                }),
              )
              .min(1)
              .max(50),
          }),
          z.object({
            type: z.literal("shortlist"),
            items: z
              .array(
                z.object({
                  applicationId: z.string().uuid(),
                  reason: z.string().min(3).max(300),
                }),
              )
              .min(1)
              .max(60),
          }),
          z.object({
            type: z.literal("org_profile"),
            versionId: z.string().uuid(),
          }),
          z.object({
            type: z.literal("pay_conventions"),
            draftId: z.string().uuid(),
          }),
          z.object({
            type: z.literal("policy_finding"),
            findingId: z.string().uuid(),
          }),
          z.object({
            type: z.literal("policy_briefing"),
            briefingId: z.string().uuid(),
          }),
        ])
        .optional()
        .describe(
          "What the approval is for. An offer, requisition or JD version: approving or declining in the inbox performs the real approval step, and the approver role comes from where the item is in its chain. A rejection batch: the listed candidates are rejected with their reasons only if the person approves. A shortlist (candidates in rank order, best first, each with a one-line reason): the person ticks who goes forward — ticked candidates move to shortlisted, unticked ones already shortlisted are kept for later; nobody is rejected. A screening decision (one candidate whose screening is graded): approving moves them to the first interview round (proceed) or on hold (hold); declining keeps them in screening. An organisation profile version: approving performs the real approval by the HR head or an owner. Pay conventions (a proposal of the organisation's pay zones, regions, reporting currency and tolerance): approving applies them. A labour policy finding (a change found on an official source, with its quote): approving makes its rule one of the organisation's rules.",
        ),
    }),
  },
  handoff: {
    description:
      "Stop and hand the work back to a person when the task is outside what you can do. Give the reason.",
    input: z.object({ reason: z.string().min(1).max(2000) }),
  },
} as const;
export type HitlName = keyof typeof HITL_TOOLS;
export const isHitl = (name: string): name is HitlName => name in HITL_TOOLS;
