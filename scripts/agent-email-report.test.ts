/**
 * Mandatory daily candidate-email report (src/lib/agent-email-report.server.ts):
 * one table per role thread per day — what each agent sent each candidate,
 * and what the budgets blocked and why. Quiet days post nothing.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, like } from "drizzle-orm";

const { db } = await import("../src/server/db");
const {
  applications,
  candidates,
  emailOutbox,
  hiringConversations,
  hiringMessages,
  organizations,
  requisitions,
  users,
} = await import("../drizzle/schema");
const report = await import("../src/lib/agent-email-report.server");

const stamp = Date.now();
let orgId: string, userId: string, reqId: string, appId: string, convId: string;
const to = `report-${stamp}@test.local`;

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  const [u] = await db
    .insert(users)
    .values({ email: `hr-r-${stamp}@test.local` })
    .returning({ id: users.id });
  userId = u!.id;
  const [o] = await db
    .insert(organizations)
    .values({ name: "Report Org", slug: `report-${stamp}`, status: "active" })
    .returning({ id: organizations.id });
  orgId = o!.id;
  const [r] = await db
    .insert(requisitions)
    .values({
      orgId,
      code: `RP-${stamp}`,
      title: "AI Intern",
      status: "approved",
      createdBy: userId,
    } as never)
    .returning({ id: requisitions.id });
  reqId = r!.id;
  const [c] = await db
    .insert(candidates)
    .values({ orgId, fullName: "Sweatha J", email: to } as never)
    .returning({ id: candidates.id });
  const [a] = await db
    .insert(applications)
    .values({ orgId, requisitionId: reqId, candidateId: c!.id, stage: "l2" } as never)
    .returning({ id: applications.id });
  appId = a!.id;
  const [cv] = await db
    .insert(hiringConversations)
    .values({ orgId, kind: "hiring", requisitionId: reqId, createdBy: userId } as never)
    .returning({ id: hiringConversations.id });
  convId = cv!.id;
  const row = (key: string, kind: string, status: string, lastError: string | null = null) => ({
    orgId,
    applicationId: appId,
    kind: kind as never,
    templateName: kind,
    toEmail: to,
    idempotencyKey: `${key}-${stamp}`,
    status: status as never,
    lastError,
  });
  await db
    .insert(emailOutbox)
    .values([
      row("interview-slots:a", "interview_slots", "sent"),
      row(
        "interview-invite:b",
        "interview_invite",
        "suppressed",
        "budget: picked from the link — the L2 booking already went as the pick-a-time link, so no separate confirmation",
      ),
      row("interview-reminder:c", "interview_reminder", "sent"),
      row("stage:d", "stage_update", "suppressed", "superseded by a newer stage update"),
      { ...row("panel:e", "interviewer_reminder", "sent"), toEmail: `panel-${stamp}@test.local` },
    ]);
});

afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(users).where(eq(users.id, userId));
});

describe("candidate email report", () => {
  test("names who sent what, and what was blocked and why", async () => {
    const lines = await report.emailReportLines(orgId, reqId, new Date(Date.now() - 864e5));
    const md = report.reportMarkdown(lines)!;
    expect(md).toContain("2 sent, 1 blocked");
    expect(md).toContain("interview slots");
    expect(md).toContain("no separate confirmation");
    // Superseded mail and the panel's mail are not in the candidate report.
    expect(md).not.toContain("stage update");
    expect(md).not.toContain("interviewer reminder");
    expect(md).not.toMatch(/\b[a-z]+_[a-z_]+ agent\b/);
  });

  test("posted once a day, after the hour, to the role's thread", async () => {
    const evening = new Date("2026-12-12T13:30:00Z"); // 19:00 IST
    const morning = new Date("2026-12-12T03:30:00Z"); // 09:00 IST
    // The report window is the 24 hours before `now`: put the rows in it.
    await db
      .update(emailOutbox)
      .set({ createdAt: new Date(evening.getTime() - 3600_000) })
      .where(eq(emailOutbox.orgId, orgId));
    expect(await report.postEmailReports(orgId, morning)).toBe(0);
    expect(await report.postEmailReports(orgId, evening)).toBe(1);
    expect(await report.postEmailReports(orgId, evening)).toBe(0);
    const posted = await db
      .select()
      .from(hiringMessages)
      .where(
        and(
          eq(hiringMessages.conversationId, convId),
          like(hiringMessages.body, `**${report.REPORT_TITLE}%`),
        ),
      );
    expect(posted).toHaveLength(1);
  });

  test("a quiet day posts nothing", () => {
    expect(report.reportMarkdown([])).toBeNull();
  });
});
