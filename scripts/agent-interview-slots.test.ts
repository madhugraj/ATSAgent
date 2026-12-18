/**
 * Interview scheduling (docs/agentic-plan.md §13.4): working-hour slots in the
 * organisation's time zone, free slots that avoid booked rounds and open
 * offers, the candidate choosing a time from a private link (booked once,
 * both invites), "none of these work", expiry, the interviewer's brief on any
 * booking, and the health rule — against the disposable database. No calendar
 * is connected for the test org, so availability falls back to ATSIQ's own
 * bookings and says so.
 * Run: DATABASE_URL=postgres://…/atsagent_test SESSION_SECRET=… bun test scripts/agent-interview-slots.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

const { db } = await import("../src/server/db");
const {
  agentIssues,
  applications,
  candidates,
  emailOutbox,
  hiringConversations,
  hiringMessages,
  interviewSlotOffers,
  interviews,
  orgMembers,
  organizations,
  requisitions,
  users,
} = await import("../drizzle/schema");
const cal = await import("../src/lib/calendar-availability.server");
const rawOffers = await import("../src/lib/slot-offers.server");
// Offered times reach the candidate once the panel agrees: these tests agree at once.
const offers = {
  ...rawOffers,
  offerSlotsCore: async (...a: Parameters<typeof rawOffers.offerSlotsCore>) => {
    const r = await rawOffers.offerSlotsCore(...a);
    await panelAgrees(r.offerId);
    return r;
  },
};
/** The panel agrees an offer's times (each panelist accepts), as the confirm links would. */
async function panelAgrees(offerId: string): Promise<void> {
  const { interviewConfirmations } = await import("../drizzle/schema");
  const conf = await import("../src/lib/interview-confirmations.server");
  const rows = await db
    .select({ token: interviewConfirmations.token })
    .from(interviewConfirmations)
    .where(eq(interviewConfirmations.offerId, offerId));
  for (const r of rows) await conf.answerConfirmation(r.token, true, null);
}

const stamp = Date.now();
const TZ = "UTC"; // the test org has no email settings row → default time zone
let orgId: string;
let userId: string;
let role: string;
let app: string;
const interviewer = `panel-${stamp}@test.local`;

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  const [u] = await db.insert(users).values({ email: interviewer }).returning({ id: users.id });
  userId = u!.id;
  const [o] = await db
    .insert(organizations)
    .values({ name: "Slots Org", slug: `slots-${stamp}`, status: "active" })
    .returning({ id: organizations.id });
  orgId = o!.id;
  await db.insert(orgMembers).values({
    orgId,
    userId,
    email: interviewer,
    fullName: "Priya Natarajan",
    status: "active",
    isOwner: true,
  } as never);
  const [r] = await db
    .insert(requisitions)
    .values({
      orgId,
      code: `REQ-I-${stamp}`,
      title: "UI/UX Engineer",
      status: "approved",
      createdBy: userId,
    })
    .returning({ id: requisitions.id });
  role = r!.id;
  const [c] = await db
    .insert(candidates)
    .values({ orgId, fullName: "Asha Raman", email: `asha-${stamp}@cand.local`, skills: ["Figma"] })
    .returning({ id: candidates.id });
  const [a] = await db
    .insert(applications)
    .values({ orgId, requisitionId: role, candidateId: c!.id, stage: "shortlisted" })
    .returning({ id: applications.id });
  app = a!.id;
});

afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(users).where(eq(users.id, userId));
});

beforeEach(async () => {
  await db.delete(interviewSlotOffers).where(eq(interviewSlotOffers.orgId, orgId));
  await db.delete(interviews).where(eq(interviews.orgId, orgId));
  await db.delete(emailOutbox).where(eq(emailOutbox.orgId, orgId));
  await db.delete(hiringConversations).where(eq(hiringConversations.orgId, orgId));
  await db.delete(agentIssues).where(eq(agentIssues.orgId, orgId));
  // In an interview round already (time offers need screening on record or an L-stage).
  await db.update(applications).set({ stage: "l1" }).where(eq(applications.id, app));
});

const day = (n: number) => new Date(Date.now() + n * 864e5);
/**
 * The n-th weekday from today, at `hour`:00 UTC. Counting weekdays (rather
 * than skipping a weekend landing forward) keeps different `n` on different
 * days whatever weekday the suite runs on.
 */
function weekdayAt(n: number, hour = 11) {
  const d = day(0);
  for (let left = n; left > 0;) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (![0, 6].includes(d.getUTCDay())) left--;
  }
  d.setUTCHours(hour, 0, 0, 0);
  return d;
}
async function thread() {
  const [c] = await db
    .insert(hiringConversations)
    .values({ orgId, createdBy: userId, requisitionId: role, status: "active" })
    .returning();
  return c!;
}
const lastDesk = async (id: string) =>
  (
    await db
      .select()
      .from(hiringMessages)
      .where(eq(hiringMessages.conversationId, id))
      .orderBy(hiringMessages.createdAt)
  ).at(-1);

/**
 * Simulate an offer's e-mail not having gone out yet. enqueueEmail drains the
 * outbox with a fire-and-forget `void processEmailOutbox()`, which can claim
 * the queued row and mark it sent — or fail the send and re-queue it with
 * backoff — at any moment, racing the withdrawal below. Replace the row
 * instead of re-queuing it: a fresh row an hour out is never due, so no drain
 * claims it, and a drain already holding the old row finishes into an id that
 * no longer exists.
 */
async function markUnsent(offerId: string): Promise<void> {
  const key = `interview-slots:${offerId}`;
  const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.idempotencyKey, key));
  if (!row) throw new Error(`no outbox row ${key}`);
  await db.delete(emailOutbox).where(eq(emailOutbox.id, row.id));
  await db.insert(emailOutbox).values({
    orgId: row.orgId,
    applicationId: row.applicationId,
    kind: row.kind,
    templateName: row.templateName,
    toEmail: row.toEmail,
    replyTo: row.replyTo,
    templateData: row.templateData,
    attachments: row.attachments,
    idempotencyKey: key,
    status: "queued",
    availableAt: new Date(Date.now() + 3_600_000),
  });
}

describe("time zones and working hours", () => {
  test("a wall-clock time in a zone maps to the right instant", () => {
    // 10:00 in Kolkata (UTC+5:30) is 04:30 UTC.
    expect(new Date(cal.zonedTime(2026, 9, 12, 10, 0, "Asia/Kolkata")).toISOString()).toBe(
      "2026-10-12T04:30:00.000Z",
    );
    // 10:00 in New York on 12 Oct 2026 (EDT, UTC-4) is 14:00 UTC.
    expect(new Date(cal.zonedTime(2026, 9, 12, 10, 0, "America/New_York")).toISOString()).toBe(
      "2026-10-12T14:00:00.000Z",
    );
  });

  test("slots: weekdays only, 10:00–17:00 local, ending by 17:00, at least 18 hours ahead", () => {
    // Friday 9 Oct 2026, 09:00 IST.
    const now = Date.parse("2026-10-09T03:30:00Z");
    const s = cal.workingSlots({ now, timeZone: "Asia/Kolkata", durationMins: 60, days: 4 });
    // Saturday and Sunday skipped: the first is Monday 12 Oct 10:00 IST.
    expect(new Date(s[0]!).toISOString()).toBe("2026-10-12T04:30:00.000Z");
    // 10:00, 10:30 … 16:00 → 13 starts on each weekday.
    expect(s.filter((x) => new Date(x).getUTCDate() === 12)).toHaveLength(13);
    expect(s.every((x) => x >= now + 18 * 3600_000)).toBe(true);
  });
});

describe("free slots", () => {
  test("avoid booked rounds and times offered to someone else; say the calendar was not checked", async () => {
    const r1 = await cal.findFreeSlots(orgId, {
      interviewerEmail: interviewer,
      durationMins: 60,
      count: 3,
      timeZone: TZ,
    });
    expect(r1.slots).toHaveLength(3);
    expect(r1.checkedWith).toBeNull();
    expect(r1.note).toMatch(/No Google or Microsoft calendar is connected/);
    // Spread over three different days.
    expect(new Set(r1.slots.map((s) => s.slice(0, 10))).size).toBe(3);
    // Book the first, offer the second: neither comes back.
    await db.insert(interviews).values({
      orgId,
      applicationId: app,
      level: 1,
      interviewerEmail: interviewer,
      scheduledAt: new Date(r1.slots[0]!),
      durationMins: 60,
    });
    // A person moved them on to round 2 (times are offered only for their current round).
    await db.update(applications).set({ stage: "l2" }).where(eq(applications.id, app));
    await offers.offerSlotsCore(
      orgId,
      { userId, runId: null },
      {
        applicationId: app,
        level: 2,
        interviewerEmail: interviewer,
        slots: [r1.slots[1]!, r1.slots[2]!],
        durationMins: 60,
        mode: "online",
      },
    );
    const r2 = await cal.findFreeSlots(orgId, {
      interviewerEmail: interviewer,
      durationMins: 60,
      count: 5,
      timeZone: TZ,
    });
    for (const s of r1.slots) expect(r2.slots).not.toContain(s);
  });

  test("a round already scored (completed) still occupies its time", async () => {
    const r1 = await cal.findFreeSlots(orgId, {
      interviewerEmail: interviewer,
      durationMins: 60,
      count: 3,
      timeZone: TZ,
    });
    await db.insert(interviews).values({
      orgId,
      applicationId: app,
      level: 1,
      status: "completed",
      interviewerEmail: interviewer,
      scheduledAt: new Date(r1.slots[0]!),
      durationMins: 60,
    });
    const r2 = await cal.findFreeSlots(orgId, {
      interviewerEmail: interviewer,
      durationMins: 60,
      count: 5,
      timeZone: TZ,
    });
    expect(r2.slots).not.toContain(r1.slots[0]);
    expect((await cal.isFree(orgId, interviewer, r1.slots[0]!, 60)).free).toBe(false);
  });

  test("a next round's times start after the candidate's earlier round ends", async () => {
    const l1 = weekdayAt(6);
    await db.insert(interviews).values({
      orgId,
      applicationId: app,
      level: 1,
      status: "completed",
      interviewerEmail: interviewer,
      scheduledAt: l1,
      durationMins: 60,
    });
    const nb = await cal.roundNotBefore(orgId, app, 2);
    expect(nb!.getTime()).toBe(l1.getTime() + 3600_000);
    expect(await cal.roundNotBefore(orgId, app, 1)).toBeNull();
    const r = await cal.findFreeSlots(orgId, {
      interviewerEmail: interviewer,
      durationMins: 60,
      count: 3,
      timeZone: TZ,
      notBefore: nb,
    });
    expect(r.slots.length).toBeGreaterThan(0);
    for (const s of r.slots) expect(Date.parse(s)).toBeGreaterThanOrEqual(nb!.getTime());
    // In round 2 now, L2 times before L1 has ended are still refused.
    await db.update(applications).set({ stage: "l2" }).where(eq(applications.id, app));
    await expect(
      offers.offerSlotsCore(
        orgId,
        { userId, runId: null },
        {
          applicationId: app,
          level: 2,
          interviewerEmail: interviewer,
          slots: [weekdayAt(3), weekdayAt(4)].map((d) => d.toISOString()),
          durationMins: 60,
          mode: "online",
        },
      ),
    ).rejects.toThrow(/must start after the candidate's earlier round ends/);
  });
});

describe("the candidate chooses the time", () => {
  async function offer() {
    const slots = [weekdayAt(3), weekdayAt(4, 14), weekdayAt(5)].map((d) => d.toISOString());
    const r = await offers.offerSlotsCore(
      orgId,
      { userId, runId: null },
      {
        applicationId: app,
        level: 1,
        interviewerEmail: interviewer,
        slots,
        durationMins: 60,
        mode: "online",
        agenda: "Design systems depth",
      },
    );
    const [row] = await db
      .select()
      .from(interviewSlotOffers)
      .where(eq(interviewSlotOffers.id, r.offerId));
    return { ...r, token: row!.token };
  }

  async function offerSlotsAt(when: Date[]) {
    return offers.offerSlotsCore(
      orgId,
      { userId, runId: null },
      {
        applicationId: app,
        level: 1,
        interviewerEmail: interviewer,
        slots: when.map((d) => d.toISOString()),
        durationMins: 60,
        mode: "online",
      },
    );
  }

  test("an offer emails the candidate a private link; a clashing time is refused", async () => {
    const o = await offer();
    expect(o.slots).toHaveLength(3);
    // Target the offer's own row: the offer's panel agreement queues another
    // e-mail too, and an unordered org-wide select may return that one first.
    const [mail] = await db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.idempotencyKey, `interview-slots:${o.offerId}`));
    expect(mail).toMatchObject({ kind: "interview_slots" });
    expect((mail!.templateData as Record<string, string>)["chooseUrl"]).toMatch(
      new RegExp(`/schedule/${o.token}$`),
    );
    await db.insert(interviews).values({
      orgId,
      applicationId: app,
      level: 1,
      interviewerEmail: interviewer,
      scheduledAt: weekdayAt(8),
      durationMins: 60,
    });
    await expect(
      offers.offerSlotsCore(
        orgId,
        { userId, runId: null },
        {
          applicationId: app,
          level: 1,
          interviewerEmail: interviewer,
          slots: [weekdayAt(8).toISOString(), weekdayAt(8, 15).toISOString()],
          durationMins: 60,
          mode: "online",
        },
      ),
    ).rejects.toThrow(/not free: .*another interview is booked then/);
  });

  test("a newer offer for the round withdraws the older one's unsent e-mail", async () => {
    const first = await offer();
    // Its e-mail has not gone out yet (e.g. the process that queued it exited first).
    await markUnsent(first.offerId);
    const second = await offerSlotsAt([weekdayAt(6), weekdayAt(7, 14)]);
    const mails = await db.select().from(emailOutbox).where(eq(emailOutbox.orgId, orgId));
    const of = (id: string) => mails.find((m) => m.idempotencyKey === `interview-slots:${id}`)!;
    expect(of(first.offerId).status).toBe("suppressed");
    expect(of(second.offerId).status).not.toBe("suppressed");
    // Chosen before its e-mail went out: the e-mail is withdrawn too.
    await markUnsent(second.offerId);
    const [row] = await db
      .select({ token: interviewSlotOffers.token })
      .from(interviewSlotOffers)
      .where(eq(interviewSlotOffers.id, second.offerId));
    expect(await offers.chooseSlot(row!.token, second.slots[0]!)).toMatchObject({ booked: true });
    const [after] = await db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.idempotencyKey, `interview-slots:${second.offerId}`));
    expect(after!.status).toBe("suppressed");
  });

  test("an agent never puts a second set of times out while one is open; a person may replace it", async () => {
    // 12 Dec: two triggers started two coordinator runs; the panel got two
    // "times to agree" emails 33 seconds apart.
    const first = await offerSlotsAt([weekdayAt(6), weekdayAt(7, 14)]);
    await expect(
      offers.offerSlotsCore(
        orgId,
        { userId, runId: "00000000-0000-0000-0000-000000000001" },
        {
          applicationId: app,
          level: 1,
          interviewerEmail: interviewer,
          slots: [weekdayAt(8).toISOString(), weekdayAt(9, 14).toISOString()],
          durationMins: 60,
          mode: "online",
        },
      ),
    ).rejects.toThrow(/already out for this L1 round.*wait for the panel/);
    const [still] = await db
      .select({ status: interviewSlotOffers.status })
      .from(interviewSlotOffers)
      .where(eq(interviewSlotOffers.id, first.offerId));
    expect(still!.status).toBe("offered");
    // A person replacing it is still allowed.
    const second = await offerSlotsAt([weekdayAt(8), weekdayAt(9, 14)]);
    expect(second.offerId).not.toBe(first.offerId);
  });

  test("only the round they are in: no round-2 times while they are in round 1", async () => {
    expect(offers.roundNotYet("l1", 1)).toBeNull();
    expect(offers.roundNotYet("shortlisted", 1)).toBeNull();
    expect(offers.roundNotYet("l2", 2)).toBeNull();
    expect(offers.roundNotYet("l1", 2)).toMatch(/in round 1; times for round 2/);
    expect(offers.roundNotYet("shortlisted", 2)).toMatch(/in round 1/);
    expect(offers.roundNotYet("rejected", 1)).toMatch(/cannot be offered/);
    await expect(
      offers.offerSlotsCore(
        orgId,
        { userId, runId: null },
        {
          applicationId: app,
          level: 2,
          interviewerEmail: interviewer,
          slots: [weekdayAt(6).toISOString(), weekdayAt(7).toISOString()],
          durationMins: 60,
          mode: "online",
        },
      ),
    ).rejects.toThrow(/in round 1; times for round 2/);
  });

  test("none of these work: the unsent e-mail is withdrawn with the offer", async () => {
    const o = await offer();
    await markUnsent(o.offerId);
    expect(await offers.declineSlots(o.token, "not this week")).toBe(true);
    const [m] = await db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.idempotencyKey, `interview-slots:${o.offerId}`));
    expect(m!.status).toBe("suppressed");
  });

  test("names fall back to the email; a booking without a meeting provider says so", async () => {
    expect(offers.displayName(null, "madhu.r@yavar.ai")).toBe("Madhu");
    expect(offers.displayName("  Priya N ", "x@y.z")).toBe("Priya N");
    const o = await offer();
    const r = await offers.chooseSlot(o.token, o.slots[0]!);
    expect(r).toMatchObject({ booked: true, hasMeetingLink: false });
    expect((await offers.publicOffer(o.token))!).toMatchObject({
      status: "booked",
      hasMeetingLink: false,
    });
  });

  test("an online offer uses the connected meeting provider when none is named", async () => {
    const { sourceIntegrations } = await import("../drizzle/schema");
    expect(await offers.connectedMeetingProvider(orgId)).toBeNull();
    await db.insert(sourceIntegrations).values({
      orgId,
      provider: "teams",
      label: "Microsoft Teams",
      category: "meetings",
      enabled: true,
      hasCredentials: true,
    } as never);
    try {
      expect(await offers.connectedMeetingProvider(orgId)).toBe("teams");
      const o = await offer();
      const [row] = await db
        .select({ provider: interviewSlotOffers.meetingProvider })
        .from(interviewSlotOffers)
        .where(eq(interviewSlotOffers.id, o.offerId));
      expect(row!.provider).toBe("teams");
    } finally {
      await db.delete(sourceIntegrations).where(eq(sourceIntegrations.orgId, orgId));
    }
  });

  test("the public view shows the round and times, nothing about the candidate", async () => {
    const o = await offer();
    const p = (await offers.publicOffer(o.token))!;
    expect(p).toMatchObject({
      orgName: "Slots Org",
      jobTitle: "UI/UX Engineer",
      roundLabel: "L1 interview",
      withText: "the hiring team",
      status: "offered",
    });
    // Staff are confidential: no interviewer's name or e-mail on the public page.
    expect(JSON.stringify(p)).not.toMatch(/Priya|Natarajan|panel-/);
    expect(p.slots).toHaveLength(3);
    expect(JSON.stringify(p)).not.toMatch(/asha|Raman|@/i);
    expect(await offers.publicOffer("0".repeat(64))).toBeNull();
  });

  test("picking a time books it once, with invites to both and the thread told", async () => {
    const conv = await thread();
    const o = await offer();
    const r = await offers.chooseSlot(o.token, o.slots[1]!);
    expect(r).toMatchObject({ booked: true, at: o.slots[1] });
    const [iv] = await db.select().from(interviews).where(eq(interviews.applicationId, app));
    expect(iv).toMatchObject({
      level: 1,
      interviewerEmail: interviewer,
      agenda: "Design systems depth",
    });
    const [a] = await db.select().from(applications).where(eq(applications.id, app));
    expect(a!.stage).toBe("l1");
    const kinds = (await db.select().from(emailOutbox).where(eq(emailOutbox.orgId, orgId)))
      .map((m) => m.kind)
      .sort();
    expect(kinds).toEqual([
      "interview_invite",
      "interview_slots",
      "interviewer_brief",
      "panel_time_check",
    ]);
    const brief = (
      await db.select().from(emailOutbox).where(eq(emailOutbox.kind, "interviewer_brief"))
    ).find((m) => m.orgId === orgId)!;
    expect(brief.toEmail).toBe(interviewer);
    expect((brief.templateData as Record<string, string>)["candidateName"]).toBe("Asha Raman");
    expect((brief.attachments as { filename: string }[])[0]!.filename).toMatch(/\.ics$/);
    expect((await lastDesk(conv.id))!.body).toMatch(/^Asha Raman chose .* It is booked/);
    // The candidate's invite and its calendar file say who it is with, never a name.
    const invite = (
      await db.select().from(emailOutbox).where(eq(emailOutbox.kind, "interview_invite"))
    ).find((m) => m.orgId === orgId)!;
    expect(invite.toEmail).toMatch(/^asha-/);
    expect((invite.templateData as Record<string, string>)["withText"]).toBe("the hiring team");
    const ics = Buffer.from(
      (invite.attachments as { contentBase64: string }[])[0]!.contentBase64,
      "base64",
    ).toString("utf8");
    expect(ics).toContain("With: the hiring team");
    expect(JSON.stringify(invite.templateData) + ics).not.toMatch(/Priya|Natarajan|panel-\d/);
    expect(await offers.chooseSlot(o.token, o.slots[0]!)).toMatchObject({ booked: false });
  });

  test("on an AI scheduling call: only an offered time — never an unagreed alternate", async () => {
    const conv = await thread();
    const o = await offer();
    const alternate = weekdayAt(6, 15).toISOString();
    const call = { callId: "00000000-0000-4000-8000-000000000001", alternates: [alternate] };
    // A free calendar is not the panel's yes: the alternate is refused, by phone too.
    for (const t of [alternate, weekdayAt(7).toISOString()])
      expect(await offers.chooseSlotByOffer(orgId, o.offerId, t, call)).toMatchObject({
        booked: false,
        reason: "Please choose one of the times offered.",
      });
    // Another organisation cannot book this offer.
    const other = await offers.chooseSlotByOffer(
      "00000000-0000-4000-8000-000000000000",
      o.offerId,
      o.slots[0]!,
      call,
    );
    expect(other).toMatchObject({ booked: false });
    // An offered time books like a link choice, said as a phone choice.
    expect(await offers.chooseSlotByOffer(orgId, o.offerId, o.slots[0]!, call)).toMatchObject({
      booked: true,
      at: o.slots[0],
    });
    const [iv] = await db.select().from(interviews).where(eq(interviews.applicationId, app));
    expect(iv!.scheduledAt.toISOString()).toBe(o.slots[0]);
    expect((await lastDesk(conv.id))!.body).toMatch(/chose .* on the AI scheduling call/);
    // One booking per offer: the e-mailed link no longer books.
    expect(await offers.chooseSlot(o.token, o.slots[1]!)).toMatchObject({ booked: false });
  });

  test("the link alone never books a phone-only alternate", async () => {
    const o = await offer();
    expect(await offers.chooseSlot(o.token, weekdayAt(6, 15).toISOString())).toMatchObject({
      booked: false,
    });
  });

  test("none of these work: the candidate's words reach the thread; the offer closes", async () => {
    const conv = await thread();
    const o = await offer();
    expect(await offers.declineSlots(o.token, "  Evenings after 6 pm please  ")).toBe(true);
    const [row] = await db
      .select()
      .from(interviewSlotOffers)
      .where(eq(interviewSlotOffers.token, o.token));
    expect(row).toMatchObject({ status: "declined", candidateNote: "Evenings after 6 pm please" });
    expect((await lastDesk(conv.id))!.body).toMatch(
      /none of the offered times .*"Evenings after 6 pm please"/,
    );
    expect(await offers.chooseSlot(o.token, o.slots[0]!)).toMatchObject({ booked: false });
  });

  test("an unanswered offer expires and the thread hears about it", async () => {
    const conv = await thread();
    const o = await offer();
    await db
      .update(interviewSlotOffers)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(interviewSlotOffers.token, o.token));
    expect(await offers.expireOffers(orgId)).toBe(1);
    expect((await lastDesk(conv.id))!.body).toMatch(
      /did not choose a time .* before the link expired/,
    );
  });

  test("health: offers repeatedly not taken up are flagged", async () => {
    const { evaluateAgentHealth } = await import("../src/server/agents/health.server");
    for (let i = 0; i < 3; i++) {
      const o = await offer();
      await db
        .update(interviewSlotOffers)
        .set({ status: "expired" })
        .where(eq(interviewSlotOffers.token, o.token));
    }
    await evaluateAgentHealth({ orgId });
    const open = await db
      .select()
      .from(agentIssues)
      .where(and(eq(agentIssues.orgId, orgId), eq(agentIssues.rule, "interview.slots_unanswered")));
    expect(open).toHaveLength(1);
    expect(open[0]!.detail).toMatchObject({ closed: 3, missed: 3 });
  });
});

describe("the interviewer's brief", () => {
  test("a round booked on the Interviews page also briefs the interviewer", async () => {
    const { scheduleInterviewCore } = await import("../src/lib/interviews.functions");
    await scheduleInterviewCore(
      { orgId, actor: "test" },
      {
        applicationId: app,
        level: 1,
        interviewer: "Priya Natarajan",
        interviewerEmail: interviewer,
        scheduledAt: weekdayAt(6).toISOString(),
        durationMins: 45,
        mode: "onsite",
      },
    );
    const mails = await db.select().from(emailOutbox).where(eq(emailOutbox.orgId, orgId));
    const brief = mails.find((m) => m.kind === "interviewer_brief")!;
    expect(brief).toMatchObject({ toEmail: interviewer });
    expect(brief.templateData).toMatchObject({
      interviewerName: "Priya Natarajan",
      roundLabel: "L1 interview",
      modeLabel: "Onsite",
    });
    expect((brief.templateData as Record<string, string>)["scorecardUrl"]).toMatch(
      /\/interviews\/mine$/,
    );
  });
});
