/**
 * Mandatory daily candidate-email report. Once a day (after DIGEST_HOUR in the
 * organisation's time zone) every role's hiring desk gets one table: per
 * candidate, each email sent in the last 24 hours, who sent it, and every
 * email the guardrails blocked (round budget, per-candidate cap) with why.
 * Quiet days post nothing. Server-only.
 */
import { and, eq, gte, inArray, like, sql } from "drizzle-orm";

import { db } from "../server/db";
import {
  applications,
  candidates,
  emailOutbox,
  hiringConversations,
  hiringMessages,
  type EmailOutboxKind,
} from "@db/schema";
import { agentDisplayName } from "./agents.catalog";

export const REPORT_TITLE = "Candidate email report";

/** Who sends this email (pure): an agent's name, or the system / a person. */
export function senderOf(kind: EmailOutboxKind, key: string): string {
  if (key.startsWith("interview-moved:")) return agentDisplayName("interview", "Interview agent");
  switch (kind) {
    case "interview_slots":
    case "interview_invite":
    case "interview_reminder":
      return agentDisplayName("interview", "Interview agent");
    case "document_request":
      return agentDisplayName("onboarding", "Pre-onboarding agent");
    case "assessment_invite":
    case "screening_call_booked":
      return agentDisplayName("screening", "Screening agent");
    case "role_invite":
    case "pool_match_intro":
      return agentDisplayName("sourcing", "Sourcing agent");
    case "compensation_form":
    case "offer_negotiation":
      return agentDisplayName("offer", "Offer agent");
    case "offer_released":
      return "A person (offer release)";
    case "ack":
      return "System (application received)";
    default:
      return "System (stage update)";
  }
}

const what = (kind: EmailOutboxKind, key: string) =>
  key.startsWith("interview-moved:") ? "interview moved" : kind.replace(/_/g, " ");

export interface ReportLine {
  candidate: string;
  sender: string;
  email: string;
  sent: number;
  blocked: number;
  why: string | null;
}

/** The report's lines for one role over a window (org-scoped). */
export async function emailReportLines(
  orgId: string,
  requisitionId: string,
  since: Date,
): Promise<ReportLine[]> {
  const rows = await db
    .select({
      candidate: candidates.fullName,
      kind: emailOutbox.kind,
      key: emailOutbox.idempotencyKey,
      status: emailOutbox.status,
      err: emailOutbox.lastError,
    })
    .from(emailOutbox)
    .innerJoin(applications, eq(applications.id, emailOutbox.applicationId))
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .where(
      and(
        eq(emailOutbox.orgId, orgId),
        eq(applications.orgId, orgId),
        eq(applications.requisitionId, requisitionId),
        // Mail to the candidate only, not the panel.
        sql`${emailOutbox.toEmail} = lower(${candidates.email})`,
        gte(emailOutbox.createdAt, since),
        inArray(emailOutbox.status, ["queued", "held", "sent", "suppressed", "failed"]),
      ),
    );
  const lines = new Map<string, ReportLine>();
  for (const r of rows) {
    const blocked =
      r.status === "suppressed" && (r.err?.startsWith("budget:") || r.err?.startsWith("cap:"));
    // Superseded or withdrawn mail was never meant to go: not reported.
    if (r.status === "suppressed" && !blocked) continue;
    const email = what(r.kind, r.key);
    const sender = senderOf(r.kind, r.key);
    const id = `${r.candidate}|${sender}|${email}`;
    const line = lines.get(id) ?? {
      candidate: r.candidate ?? "Candidate",
      sender,
      email,
      sent: 0,
      blocked: 0,
      why: null,
    };
    if (blocked) {
      line.blocked += 1;
      line.why = (r.err ?? "").replace(/^(budget|cap): /, "");
    } else line.sent += 1;
    lines.set(id, line);
  }
  return [...lines.values()].sort(
    (a, b) => a.candidate.localeCompare(b.candidate) || a.sender.localeCompare(b.sender),
  );
}

/** The report as desk markdown (pure); null when nothing was sent or blocked. */
export function reportMarkdown(lines: ReportLine[]): string | null {
  if (!lines.length) return null;
  const esc = (s: string) => s.replace(/\|/g, "/");
  const sent = lines.reduce((n, l) => n + l.sent, 0);
  const blocked = lines.reduce((n, l) => n + l.blocked, 0);
  return [
    `**${REPORT_TITLE} — last 24 hours:** ${sent} sent, ${blocked} blocked`,
    "",
    "| Candidate | Sent by | Email | Sent | Blocked | Why blocked |",
    "|---|---|---|---|---|---|",
    ...lines.map(
      (l) =>
        `| ${esc(l.candidate)} | ${esc(l.sender)} | ${l.email} | ${l.sent} | ${l.blocked} | ${l.why ? esc(l.why) : ""} |`,
    ),
  ].join("\n");
}

/**
 * Post today's report to every live role thread in the organisation, once a
 * day after `hour` local time. Returns how many were posted.
 */
export async function postEmailReports(
  orgId: string,
  now = new Date(),
  hour = 18,
): Promise<number> {
  const { getOrgEmailSettings } = await import("./email-outbox.server");
  const { localDayHour } = await import("../server/agents/alerts.server");
  const tz = (await getOrgEmailSettings(orgId)).timezone || "UTC";
  const local = localDayHour(now, tz);
  if (local.hour < hour) return 0;
  const { postMessage } = await import("../server/desk/desk.server");
  const convs = await db
    .select({ id: hiringConversations.id, req: hiringConversations.requisitionId })
    .from(hiringConversations)
    .where(
      and(
        eq(hiringConversations.orgId, orgId),
        eq(hiringConversations.kind, "hiring"),
        sql`${hiringConversations.requisitionId} is not null`,
        sql`${hiringConversations.status} <> 'closed'`,
        sql`${hiringConversations.deletedAt} is null`,
      ),
    );
  let posted = 0;
  for (const c of convs) {
    const [done] = await db
      .select({ id: hiringMessages.id })
      .from(hiringMessages)
      .where(
        and(
          eq(hiringMessages.orgId, orgId),
          eq(hiringMessages.conversationId, c.id),
          like(hiringMessages.body, `**${REPORT_TITLE}%`),
          gte(hiringMessages.createdAt, new Date(now.getTime() - 20 * 3600_000)),
        ),
      )
      .limit(1);
    if (done) continue;
    const body = reportMarkdown(
      await emailReportLines(orgId, c.req!, new Date(now.getTime() - 864e5)),
    );
    if (!body) continue;
    await postMessage({ id: c.id, orgId }, { role: "desk", body });
    posted += 1;
  }
  return posted;
}
