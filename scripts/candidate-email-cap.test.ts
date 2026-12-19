/**
 * Guardrail on automated mail to one candidate (src/lib/email-outbox.server.ts):
 * across every candidate kind, at most CANDIDATE_DAILY_CAP in 24 hours and
 * CANDIDATE_WEEKLY_CAP in 7 days; the rest is stored suppressed, never sent.
 * Acks and released offers are exempt; staff mail is not counted.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

const { db } = await import("../src/server/db");
const { emailOutbox, organizations } = await import("../drizzle/schema");
const { enqueueEmail, releaseHeldEmails, capReason, CANDIDATE_DAILY_CAP, CANDIDATE_WEEKLY_CAP } =
  await import("../src/lib/email-outbox.server");

const stamp = Date.now();
let orgId: string;
// Far future so the background drain never claims (and fails) these rows.
const later = new Date(Date.now() + 30 * 864e5);

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  const [o] = await db
    .insert(organizations)
    .values({ name: "Cap Org", slug: `cap-${stamp}`, status: "active" })
    .returning({ id: organizations.id });
  orgId = o!.id;
});

afterAll(async () => {
  await db.delete(emailOutbox).where(eq(emailOutbox.orgId, orgId));
  await db.delete(organizations).where(eq(organizations.id, orgId));
});

const send = (to: string, kind: Parameters<typeof enqueueEmail>[0]["kind"], n: number) =>
  enqueueEmail({
    orgId,
    kind,
    templateName: kind,
    toEmail: to,
    idempotencyKey: `cap-${stamp}-${to}-${kind}-${n}`,
    availableAt: later,
  });
const rows = (to: string) =>
  db
    .select({ kind: emailOutbox.kind, status: emailOutbox.status, err: emailOutbox.lastError })
    .from(emailOutbox)
    .where(and(eq(emailOutbox.orgId, orgId), eq(emailOutbox.toEmail, to)))
    .orderBy(emailOutbox.createdAt);

describe("CVs without an address", () => {
  test("nothing is queued to the stand-in address an import gives them", async () => {
    const { enqueueStageUpdates } = await import("../src/lib/email-outbox.server");
    const to = `mgcv-1415.${stamp}@no-email.atsiq.local`;
    await send(to, "interview_slots", 0);
    await enqueueStageUpdates(
      [
        { applicationId: null, toEmail: to, templateData: {}, idempotencyKey: `cap-${stamp}-ph` },
      ] as never,
      { orgId },
    );
    expect(await rows(to)).toEqual([]);
  });
});

describe("per-candidate email cap", () => {
  test("limits read plainly", () => {
    expect(capReason(0, 0)).toBeNull();
    expect(capReason(CANDIDATE_DAILY_CAP, 0)).toContain("24 hours");
    expect(capReason(0, CANDIDATE_WEEKLY_CAP)).toContain("7 days");
  });

  test("mail past the daily limit is suppressed, across kinds", async () => {
    const to = `sweatha-${stamp}@test.local`;
    const kinds = [
      "interview_slots",
      "interview_reminder",
      "interview_slots",
      "interview_reminder",
      "document_request",
    ] as const;
    for (const [i, k] of kinds.entries()) await send(to, k, i);
    const r = await rows(to);
    expect(r.filter((x) => x.status === "queued").length).toBe(CANDIDATE_DAILY_CAP);
    const held = r.filter((x) => x.status === "suppressed");
    expect(held.length).toBe(kinds.length - CANDIDATE_DAILY_CAP);
    expect(held.every((x) => x.err?.startsWith("cap:"))).toBe(true);
  });

  test("acks, released offers and staff mail are not capped", async () => {
    const to = `vishal-${stamp}@test.local`;
    for (let i = 0; i < CANDIDATE_DAILY_CAP; i++) await send(to, "interview_reminder", i);
    await send(to, "offer_released", 0);
    await send(to, "ack", 0);
    await send(to, "member_reminder", 0);
    const r = await rows(to);
    expect(r.filter((x) => x.status === "suppressed")).toEqual([]);
    await send(to, "stage_update", 9);
    expect((await rows(to)).at(-1)?.status).toBe("suppressed");
  });

  test("the weekly limit counts older mail", async () => {
    const to = `weekly-${stamp}@test.local`;
    const old = new Date(Date.now() - 3 * 864e5);
    await db.insert(emailOutbox).values(
      Array.from({ length: CANDIDATE_WEEKLY_CAP }, (_, i) => ({
        orgId,
        kind: "interview_reminder" as const,
        templateName: "interview_reminder",
        toEmail: to,
        idempotencyKey: `cap-${stamp}-old-${i}`,
        status: "sent" as const,
        createdAt: old,
      })),
    );
    await send(to, "interview_slots", 0);
    const last = (await rows(to)).at(-1);
    expect(last?.status).toBe("suppressed");
    expect(last?.err).toContain("7 days");
  });

  test("held invites are capped when released, not while waiting", async () => {
    const to = `held-${stamp}@test.local`;
    await enqueueEmail({
      orgId,
      kind: "interview_invite",
      templateName: "interview_invite",
      toEmail: to,
      idempotencyKey: `held-${stamp}:a`,
      hold: true,
    });
    for (let i = 0; i < CANDIDATE_DAILY_CAP; i++) await send(to, "interview_reminder", i);
    expect((await rows(to))[0]?.status).toBe("held");
    await releaseHeldEmails(orgId, `held-${stamp}:`);
    const held = (await rows(to)).find((x) => x.kind === "interview_invite");
    // The invite for a booked round always goes.
    expect(held?.status).toBe("queued");
  });

  test("booking confirmations and moved notices go past the cap and still count", async () => {
    const to = `sweatha2-${stamp}@test.local`;
    for (let i = 0; i < CANDIDATE_DAILY_CAP; i++) await send(to, "interview_slots", i);
    await send(to, "interview_invite", 0);
    await enqueueEmail({
      orgId,
      kind: "interview_reminder",
      templateName: "stage_update",
      toEmail: to,
      idempotencyKey: `interview-moved:${stamp}`,
      availableAt: later,
      essential: true,
    });
    await send(to, "interview_reminder", 9);
    const r = await rows(to);
    expect(r.filter((x) => x.status === "queued").length).toBe(CANDIDATE_DAILY_CAP + 2);
    expect(r.at(-1)?.status).toBe("suppressed");
  });
});
