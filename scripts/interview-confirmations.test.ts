/**
 * Interview time confirmations (migration 0085): a round a person books holds
 * the candidate's invite until the whole panel accepts, then asks the
 * candidate to confirm; a decline never reaches the candidate and tells the
 * team; offered times are e-mailed only after the panel agrees; a time the
 * candidate picked is not held. Against the local database.
 * Run: bun --env-file=.env.local test scripts/interview-confirmations.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, like, sql } from "drizzle-orm";

const { db } = await import("../src/server/db");
const {
  applications,
  candidates,
  emailOutbox,
  interviewConfirmations,
  interviewSlotOffers,
  interviews,
  orgMembers,
  organizations,
  requisitions,
  users,
} = await import("../drizzle/schema");
const conf = await import("../src/lib/interview-confirmations.server");
const { scheduleInterviewCore } = await import("../src/lib/interviews.functions");
const offers = await import("../src/lib/slot-offers.server");

const stamp = Date.now();
let orgId: string;
let userId: string;
let app: string;
const lead = `lead-${stamp}@test.local`;
const second = `second-${stamp}@test.local`;
const inDays = (d: number, h = 10) => {
  const t = new Date(Date.now() + d * 864e5);
  t.setUTCHours(h, 0, 0, 0);
  return t;
};

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  const [u] = await db.insert(users).values({ email: lead }).returning({ id: users.id });
  userId = u!.id;
  const [u2] = await db.insert(users).values({ email: second }).returning({ id: users.id });
  const [o] = await db
    .insert(organizations)
    .values({ name: "Confirm Org", slug: `confirm-${stamp}`, status: "active" })
    .returning({ id: organizations.id });
  orgId = o!.id;
  await db.insert(orgMembers).values([
    { orgId, userId, email: lead, fullName: "Priya", status: "active", isOwner: true },
    { orgId, userId: u2!.id, email: second, fullName: "Ravi", status: "active" },
  ] as never);
  const [r] = await db
    .insert(requisitions)
    .values({
      orgId,
      code: `REQ-C-${stamp}`,
      title: "AI Intern",
      status: "approved",
      createdBy: userId,
    })
    .returning({ id: requisitions.id });
  const [c] = await db
    .insert(candidates)
    .values({ orgId, fullName: "Vishal", email: `vishal-${stamp}@cand.local` })
    .returning({ id: candidates.id });
  const [a] = await db
    .insert(applications)
    .values({ orgId, requisitionId: r!.id, candidateId: c!.id, stage: "shortlisted" })
    .returning({ id: applications.id });
  app = a!.id;
});

afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(users).where(eq(users.email, lead));
  await db.delete(users).where(eq(users.email, second));
});

const invite = async (interviewId: string) =>
  db
    .select({ status: emailOutbox.status, data: emailOutbox.templateData })
    .from(emailOutbox)
    .where(
      and(
        eq(emailOutbox.orgId, orgId),
        like(emailOutbox.idempotencyKey, `${conf.invitePrefix(interviewId)}%`),
      ),
    );
const rowsOf = (interviewId: string) =>
  db
    .select()
    .from(interviewConfirmations)
    .where(eq(interviewConfirmations.interviewId, interviewId));

/** Tests reuse one candidate: free a level before booking it afresh (one live round per level). */
const freeLevel = (applicationId: string, level: number) =>
  db.execute(
    sql`update interviews set status = 'cancelled' where application_id = ${applicationId} and level = ${level} and status in ('pending_scheduling', 'scheduled', 'rescheduled')`,
  );

describe("interview confirmations", () => {
  test("panelAgreed waits for every live panelist", () => {
    expect(conf.panelAgreed([])).toBe(true);
    expect(
      conf.panelAgreed([
        { party: "panelist", state: "accepted" },
        { party: "panelist", state: "pending" },
      ]),
    ).toBe(false);
    expect(
      conf.panelAgreed([
        { party: "panelist", state: "accepted" },
        { party: "panelist", state: "superseded" },
        { party: "candidate", state: "pending" },
      ]),
    ).toBe(true);
  });

  let roundId: string;
  test("a person's booking holds the invite until the whole panel accepts", async () => {
    const r = await scheduleInterviewCore(
      { orgId, actor: "Madhu" },
      {
        applicationId: app,
        level: 1,
        interviewer: "Priya",
        interviewerEmail: lead,
        scheduledAt: inDays(3).toISOString(),
        durationMins: 60,
        mode: "online",
        panel: [{ name: "Ravi", email: second }],
      },
    );
    roundId = r.interviewId!;
    const rows = await rowsOf(roundId);
    expect(rows.filter((x) => x.party === "panelist").map((x) => x.state)).toEqual([
      "pending",
      "pending",
    ]);
    expect(rows.find((x) => x.party === "candidate")?.state).toBe("pending");
    const [inv] = await invite(roundId);
    expect(inv?.status).toBe("held");
    expect(String(inv?.data["confirmUrl"])).toContain("/confirm/");

    const [p1, p2] = rows.filter((x) => x.party === "panelist");
    expect((await conf.answerConfirmation(p1!.token, true, null)).ok).toBe(true);
    expect((await invite(roundId))[0]?.status).toBe("held");
    expect((await conf.answerConfirmation(p1!.token, true, null)).ok).toBe(false);
    await conf.answerConfirmation(p2!.token, true, null);
    expect((await invite(roundId))[0]?.status).not.toBe("held");

    const cand = rows.find((x) => x.party === "candidate")!;
    const pub = await conf.publicConfirmation(cand.token);
    expect(pub?.candidateName).toBeNull();
    await conf.answerConfirmation(cand.token, true, null);
    const view = await conf.confirmationsFor(orgId, [roundId]);
    expect(view[roundId]).toMatchObject({ candidate: "accepted", inviteHeld: false });
  });

  test("a re-schedule supersedes old answers; a decline keeps the invite held", async () => {
    await scheduleInterviewCore(
      { orgId, actor: "Madhu" },
      {
        applicationId: app,
        level: 1,
        interviewId: roundId,
        rescheduleReason: "panel clash",
        interviewer: "Priya",
        interviewerEmail: lead,
        scheduledAt: inDays(4).toISOString(),
        durationMins: 60,
        mode: "online",
        panel: [{ name: "Ravi", email: second }],
      },
    );
    const live = (await rowsOf(roundId)).filter((x) => x.state !== "superseded");
    expect(live.every((x) => x.state === "pending")).toBe(true);
    const p = live.find((x) => x.email === second)!;
    await conf.answerConfirmation(p.token, false, "On leave");
    const [i] = await db.select().from(interviews).where(eq(interviews.id, roundId));
    expect(i!.unavailable.map((u) => u.email)).toContain(second);
    // The Interview coordinator is told, as with "Can't make it".
    const { agentEvents } = await import("../drizzle/schema");
    const ev = await db
      .select({ type: agentEvents.type, payload: agentEvents.payload })
      .from(agentEvents)
      .where(
        and(eq(agentEvents.orgId, orgId), eq(agentEvents.type, "interview.panellist_unavailable")),
      );
    expect(ev).toHaveLength(1);
    expect(ev[0]!.payload).toMatchObject({ interviewId: roundId, level: 1, note: "On leave" });
    expect((await conf.confirmationsFor(orgId, [roundId]))[roundId]?.inviteHeld).toBe(true);
    // The team can still send it, on the record.
    expect(await conf.releaseInviteNow(orgId, roundId, { email: lead, userId })).toBe(1);
  });

  test("offered times reach the candidate only after the panel agrees", async () => {
    const at = [inDays(6, 9), inDays(7, 11)];
    const r = await offers.offerSlotsCore(
      orgId,
      { userId, runId: null },
      {
        applicationId: app,
        level: 1,
        interviewerEmail: lead,
        slots: at.map((d) => d.toISOString()),
        durationMins: 60,
        mode: "online",
      },
    );
    const linkOf = async () =>
      (
        await db
          .select({ at: interviewSlotOffers.linkEmailedAt })
          .from(interviewSlotOffers)
          .where(eq(interviewSlotOffers.id, r.offerId))
      )[0]!.at;
    expect(r.via).toBe("panel");
    expect(await linkOf()).toBeNull();
    const [row] = await db
      .select()
      .from(interviewConfirmations)
      .where(eq(interviewConfirmations.offerId, r.offerId));
    await conf.answerConfirmation(row!.token, true, null);
    // No phone screening in this org: no call, so the link is e-mailed now.
    expect(await linkOf()).not.toBeNull();

    // A decline on a fresh offer cancels it before the candidate hears.
    const r2 = await offers.offerSlotsCore(
      orgId,
      { userId, runId: null },
      {
        applicationId: app,
        level: 1,
        interviewerEmail: lead,
        slots: [inDays(8, 9), inDays(9, 11)].map((d) => d.toISOString()),
        durationMins: 60,
        mode: "online",
      },
    );
    const [row2] = await db
      .select()
      .from(interviewConfirmations)
      .where(eq(interviewConfirmations.offerId, r2.offerId));
    await conf.answerConfirmation(row2!.token, false, null);
    const [o] = await db
      .select()
      .from(interviewSlotOffers)
      .where(eq(interviewSlotOffers.id, r2.offerId));
    expect(o!.status).toBe("cancelled");
    expect(o!.linkEmailedAt).toBeNull();
  });

  test("workable and common times", () => {
    const t = ["2026-12-01T05:00:00.000Z", "2026-12-02T05:00:00.000Z"];
    expect(conf.workableTimes(t, { accept: true })).toEqual(t);
    expect(conf.workableTimes(t, { accept: true, okSlots: [t[1]!] })).toEqual([t[1]]);
    expect(conf.workableTimes(t, { accept: false })).toEqual([]);
    expect(
      conf.commonTimes(t, [
        { party: "panelist", state: "accepted", okSlots: null },
        { party: "panelist", state: "accepted", okSlots: [t[1]!] },
        { party: "candidate", state: "pending", okSlots: null },
      ]),
    ).toEqual([t[1]]);
    expect(
      conf.commonTimes(t, [
        { party: "panelist", state: "accepted", okSlots: [t[0]!] },
        { party: "panelist", state: "declined", okSlots: [] },
      ]),
    ).toEqual([]);
  });

  const offerTwo = (days: number[]) =>
    offers.offerSlotsCore(
      orgId,
      { userId, runId: null },
      {
        applicationId: app,
        level: 1,
        interviewerEmail: lead,
        panelEmails: [second],
        slots: days.map((d) => inDays(d, 9).toISOString()),
        durationMins: 60,
        mode: "online",
      },
    );
  const tokensOf = async (offerId: string) =>
    Object.fromEntries(
      (
        await db
          .select({ email: interviewConfirmations.email, token: interviewConfirmations.token })
          .from(interviewConfirmations)
          .where(eq(interviewConfirmations.offerId, offerId))
      ).map((r) => [r.email, r.token]),
    );

  test("the candidate is offered only the times the whole panel can do", async () => {
    const r = await offerTwo([11, 12, 13]);
    const tok = await tokensOf(r.offerId);
    await conf.answerConfirmation(tok[lead]!, {
      accept: true,
      okSlots: [r.slots[0]!, r.slots[1]!],
    });
    // Still waiting for the second panelist: nobody contacted.
    const [o1] = await db
      .select()
      .from(interviewSlotOffers)
      .where(eq(interviewSlotOffers.id, r.offerId));
    expect(o1!.linkEmailedAt).toBeNull();
    await conf.answerConfirmation(tok[second]!, {
      accept: true,
      okSlots: [r.slots[1]!, r.slots[2]!],
    });
    const [o2] = await db
      .select()
      .from(interviewSlotOffers)
      .where(eq(interviewSlotOffers.id, r.offerId));
    expect(o2!.slots.map((x) => Date.parse(x))).toEqual([Date.parse(r.slots[1]!)]);
    expect(o2!.linkEmailedAt).not.toBeNull();
  });

  test("no time in common: the offer stops and the coordinator gets the suggestions", async () => {
    // An earlier test's rejection would count toward the re-offer cap (2 a week).
    await db.execute(
      sql`delete from agent_events where subject_id = ${app} and type = 'interview.panel_times_rejected'`,
    );
    const r = await offerTwo([15, 16]);
    const tok = await tokensOf(r.offerId);
    const sugg = inDays(17, 11).toISOString();
    await conf.answerConfirmation(tok[lead]!, { accept: true, okSlots: [r.slots[0]!] });
    await conf.answerConfirmation(tok[second]!, {
      accept: true,
      okSlots: [r.slots[1]!],
      suggestedAt: sugg,
    });
    const [o] = await db
      .select()
      .from(interviewSlotOffers)
      .where(eq(interviewSlotOffers.id, r.offerId));
    expect(o!.status).toBe("cancelled");
    expect(o!.linkEmailedAt).toBeNull();
    const { agentEvents } = await import("../drizzle/schema");
    const evs = await db
      .select({ payload: agentEvents.payload })
      .from(agentEvents)
      .where(
        and(eq(agentEvents.orgId, orgId), eq(agentEvents.type, "interview.panel_times_rejected")),
      );
    const ev = evs.find((e) => (e.payload as { offerId?: string }).offerId === r.offerId);
    expect(ev?.payload).toMatchObject({
      offerId: r.offerId,
      suggested: [{ email: second, at: sugg }],
    });
  });

  const offerOf = async (offerId: string) =>
    (await db.select().from(interviewSlotOffers).where(eq(interviewSlotOffers.id, offerId)))[0]!;
  const timeChecksTo = async (offerId: string, email: string) =>
    (
      await db
        .select({ id: emailOutbox.id })
        .from(emailOutbox)
        .where(eq(emailOutbox.idempotencyKey, `panel-time-check:${offerId}:${email}`))
    ).length;

  test("a sole panellist's own suggested time is their yes: it goes to the candidate, no re-ask", async () => {
    const r = await offers.offerSlotsCore(
      orgId,
      { userId, runId: null },
      {
        applicationId: app,
        level: 1,
        interviewerEmail: lead,
        slots: [inDays(20, 9).toISOString(), inDays(21, 9).toISOString()],
        durationMins: 60,
        mode: "online",
      },
    );
    const tok = await tokensOf(r.offerId);
    const mine = inDays(22, 11).toISOString();
    await conf.answerConfirmation(tok[lead]!, { accept: false, okSlots: [], suggestedAt: mine });
    const o = await offerOf(r.offerId);
    expect(o.status).toBe("offered");
    expect(o.slots.map((x) => Date.parse(x))).toEqual([Date.parse(mine)]);
    expect(o.linkEmailedAt).not.toBeNull();
  });

  test("a new offer never re-asks a panellist about the time they suggested", async () => {
    const mine = inDays(25, 11);
    const r1 = await offerTwo([23, 24]);
    const t1 = await tokensOf(r1.offerId);
    await conf.answerConfirmation(t1[lead]!, {
      accept: false,
      okSlots: [],
      suggestedAt: mine.toISOString(),
    });
    await conf.answerConfirmation(t1[second]!, { accept: true, okSlots: [r1.slots[0]!] });
    // Ravi never agreed to Priya's time, so it is not offered; the coordinator offers again.
    expect((await offerOf(r1.offerId)).status).toBe("cancelled");
    const r2 = await offers.offerSlotsCore(
      orgId,
      { userId, runId: null },
      {
        applicationId: app,
        level: 1,
        interviewerEmail: lead,
        panelEmails: [second],
        slots: [mine.toISOString(), inDays(26, 9).toISOString()],
        durationMins: 60,
        mode: "online",
      },
    );
    // Priya already said yes to her own time: no e-mail, accepted for it alone.
    expect(await timeChecksTo(r2.offerId, lead)).toBe(0);
    expect(await timeChecksTo(r2.offerId, second)).toBe(1);
    const [row] = await db
      .select()
      .from(interviewConfirmations)
      .where(
        and(eq(interviewConfirmations.offerId, r2.offerId), eq(interviewConfirmations.email, lead)),
      );
    expect(row!.state).toBe("accepted");
    expect(row!.okSlots).toEqual([mine.toISOString()]);
    const t2 = await tokensOf(r2.offerId);
    await conf.answerConfirmation(t2[second]!, { accept: true, okSlots: [mine.toISOString()] });
    const o = await offerOf(r2.offerId);
    expect(o.slots.map((x) => Date.parse(x))).toEqual([mine.getTime()]);
    expect(o.linkEmailedAt).not.toBeNull();
  });

  test("agreed suggestions (pure): every panellist suggested or ticked it", () => {
    const t = inDays(30, 11);
    expect(
      conf.agreedSuggestions([
        { party: "panelist", state: "declined", okSlots: [], suggestedAt: t },
        { party: "panelist", state: "accepted", okSlots: [t.toISOString()], suggestedAt: null },
      ]),
    ).toEqual([t.toISOString()]);
    expect(
      conf.agreedSuggestions([
        { party: "panelist", state: "declined", okSlots: [], suggestedAt: t },
        { party: "panelist", state: "accepted", okSlots: [], suggestedAt: null },
      ]),
    ).toEqual([]);
    // A lapsed (silent) panellist never agrees by silence.
    expect(
      conf.agreedSuggestions([
        { party: "panelist", state: "declined", okSlots: [], suggestedAt: t },
        { party: "panelist", state: "lapsed", okSlots: null, suggestedAt: null },
      ]),
    ).toEqual([]);
  });

  test("the offer page lets a panellist set the length, until another has agreed", async () => {
    const r = await offerTwo([31, 32]);
    const tok = await tokensOf(r.offerId);
    const page = await conf.publicConfirmation(tok[lead]!);
    expect(page!.kind).toBe("offer");
    expect(page!.durations).toContain(45);
    await conf.answerConfirmation(tok[lead]!, { accept: true, durationMins: 45 });
    expect((await offerOf(r.offerId)).durationMins).toBe(45);
    expect((await conf.publicConfirmation(tok[second]!))!.durationMins).toBe(45);
    expect(
      await conf.answerConfirmation(tok[second]!, { accept: true, durationMins: 90 }),
    ).toMatchObject({ ok: false });
    expect(
      await conf.answerConfirmation(tok[second]!, { accept: true, durationMins: 37 }),
    ).toMatchObject({ ok: false });
  });

  test("a booked round moves to a panelist's suggested time while the candidate has not been told", async () => {
    const r = await scheduleInterviewCore(
      { orgId, actor: "Madhu" },
      {
        applicationId: app,
        level: 2,
        interviewer: "Priya",
        interviewerEmail: lead,
        scheduledAt: inDays(20, 7).toISOString(),
        durationMins: 60,
        mode: "online",
        panel: [{ name: "Ravi", email: second }],
      },
    );
    const id = r.interviewId!;
    const rows = await rowsOf(id);
    const ravi = rows.find((x) => x.email === second)!;
    const half = new Date(inDays(20, 7).getTime() + 30 * 60_000);
    await conf.answerConfirmation(ravi.token, {
      accept: false,
      note: "13.30 is okay",
      suggestedAt: half.toISOString(),
    });
    const [i] = await db.select().from(interviews).where(eq(interviews.id, id));
    expect(i!.scheduledAt!.getTime()).toBe(half.getTime());
    expect(i!.unavailable).toEqual([]);
    const live = (await rowsOf(id)).filter((x) => x.state !== "superseded");
    expect(live.find((x) => x.email === second)?.state).toBe("accepted");
    expect(live.find((x) => x.email === lead)?.state).toBe("pending");
    expect((await conf.confirmationsFor(orgId, [id]))[id]?.inviteHeld).toBe(true);
  });

  test("going back to an earlier time sends a fresh invite once the panel accepts", async () => {
    await freeLevel(app, 3);
    const at = inDays(25, 7);
    const book = (when: Date, id?: string) =>
      scheduleInterviewCore(
        { orgId, actor: "Madhu" },
        {
          applicationId: app,
          level: 3,
          interviewer: "Priya",
          interviewerEmail: lead,
          scheduledAt: when.toISOString(),
          durationMins: 60,
          mode: "online",
          ...(id ? { interviewId: id, rescheduleReason: "test" } : {}),
        },
      );
    const id = (await book(at)).interviewId!;
    await book(inDays(26, 7), id);
    await book(at, id);
    const live = (await rowsOf(id)).filter((x) => x.state !== "superseded");
    expect(live.filter((x) => x.party === "candidate")).toHaveLength(1);
    const held = (await invite(id)).filter((m) => m.status === "held");
    expect(held).toHaveLength(1);
    // The panelist is asked again for that time, with a new brief.
    const briefs = await db
      .select({ key: emailOutbox.idempotencyKey })
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.kind, "interviewer_brief"),
          like(emailOutbox.idempotencyKey, `interviewer-brief:${id}:${lead}:${at.toISOString()}%`),
        ),
      );
    expect(briefs).toHaveLength(2);
    // The same time again while they have not answered: no duplicate brief.
    await book(at, id);
    const again = await db
      .select({ key: emailOutbox.idempotencyKey })
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.kind, "interviewer_brief"),
          like(emailOutbox.idempotencyKey, `interviewer-brief:${id}:${lead}:${at.toISOString()}%`),
        ),
      );
    expect(again).toHaveLength(2);
    expect((await invite(id)).filter((m) => m.status === "held")).toHaveLength(1);
  });

  test("a silent panelist is reminded, then lapses: nothing reaches the candidate until their own yes", async () => {
    const r = await offerTwo([30, 31]);
    const tok = await tokensOf(r.offerId);
    await conf.answerConfirmation(tok[lead]!, { accept: true, okSlots: [r.slots[1]!] });
    const back = (h: number) =>
      db
        .update(interviewConfirmations)
        .set({ createdAt: new Date(Date.now() - h * 3600_000) })
        .where(
          and(
            eq(interviewConfirmations.offerId, r.offerId),
            eq(interviewConfirmations.email, second),
          ),
        );
    const reminders = () =>
      db
        .select({ to: emailOutbox.toEmail })
        .from(emailOutbox)
        .where(and(eq(emailOutbox.orgId, orgId), eq(emailOutbox.kind, "panel_reminder")));
    await back(1.5);
    await conf.sweepPanelAnswers(orgId);
    expect((await reminders()).map((m) => m.to)).toEqual([second]);
    await conf.sweepPanelAnswers(orgId);
    expect(await reminders()).toHaveLength(1);
    // The window closes: silence is never a yes. The panelist lapses, HR is
    // e-mailed, and the candidate hears nothing yet.
    await back(2.5);
    await conf.sweepPanelAnswers(orgId);
    const [row] = await db
      .select({ state: interviewConfirmations.state })
      .from(interviewConfirmations)
      .where(
        and(
          eq(interviewConfirmations.offerId, r.offerId),
          eq(interviewConfirmations.email, second),
        ),
      );
    expect(row!.state).toBe("lapsed");
    const offerRow = async () =>
      (
        await db.select().from(interviewSlotOffers).where(eq(interviewSlotOffers.id, r.offerId))
      )[0]!;
    expect((await offerRow()).status).toBe("offered");
    expect((await offerRow()).linkEmailedAt).toBeNull();
    const hr = await db
      .select({ heading: sql<string>`${emailOutbox.templateData}->>'heading'` })
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.orgId, orgId),
          sql`${emailOutbox.idempotencyKey} like 'panel-unanswered:%'`,
        ),
      );
    expect(hr.length).toBeGreaterThan(0);
    expect(hr[0]!.heading).toContain("has not answered");
    // Their late yes still counts: the candidate is then offered the common time.
    const late = await conf.answerConfirmation(tok[second]!, {
      accept: true,
      okSlots: [r.slots[1]!],
    });
    expect(late).toMatchObject({ ok: true, state: "accepted" });
    const o = await offerRow();
    expect(o.slots.map((x) => Date.parse(x))).toEqual([Date.parse(r.slots[1]!)]);
    expect(o.linkEmailedAt).not.toBeNull();
  });

  test("a time the candidate picked that the panel never approved holds their invite", async () => {
    await freeLevel(app, 1);
    const r = await scheduleInterviewCore(
      { orgId, actor: "candidate (AI scheduling call)" },
      {
        applicationId: app,
        level: 1,
        interviewer: "Priya",
        interviewerEmail: lead,
        scheduledAt: inDays(40, 11).toISOString(),
        durationMins: 60,
        mode: "online",
      },
    );
    const mails = await invite(r.interviewId!);
    expect(mails.length).toBeGreaterThan(0);
    expect(mails.every((m) => m.status === "held")).toBe(true);
  });

  test("the panel turning down a second set of times stops the coordinator", async () => {
    await db.execute(
      sql`delete from agent_events where subject_id = ${app} and type = 'interview.panel_times_rejected'`,
    );
    const reject = async (days: number[]) => {
      const r = await offerTwo(days);
      const tok = await tokensOf(r.offerId);
      await conf.answerConfirmation(tok[lead]!, { accept: true, okSlots: [r.slots[0]!] });
      await conf.answerConfirmation(tok[second]!, { accept: true, okSlots: [r.slots[1]!] });
    };
    await reject([50, 51]);
    await reject([52, 53]);
    const [{ n }] = (await db.execute(
      sql`select count(*)::int n from agent_events where subject_id = ${app} and type = 'interview.panel_times_rejected'`,
    )) as unknown as { n: number }[];
    expect(conf.REOFFER_LIMIT).toBe(2);
    expect(n).toBe(1);
    // The stop is owned: it is recorded so the round is chased until booked.
    const [{ u }] = (await db.execute(
      sql`select count(*)::int u from agent_events where subject_id = ${app} and type = 'interview.time_unagreed'`,
    )) as unknown as { u: number }[];
    expect(u).toBe(1);
  });

  test("rejections from before the round last did not happen do not count toward the cap", async () => {
    await db.execute(
      sql`delete from agent_events where subject_id = ${app} and type in ('interview.panel_times_rejected', 'interview.time_unagreed', 'interview.missed')`,
    );
    const reject = async (days: number[]) => {
      const r = await offerTwo(days);
      const tok = await tokensOf(r.offerId);
      await conf.answerConfirmation(tok[lead]!, { accept: true, okSlots: [r.slots[0]!] });
      await conf.answerConfirmation(tok[second]!, { accept: true, okSlots: [r.slots[1]!] });
    };
    await reject([54, 55]);
    const { emitAgentEvent } = await import("../src/server/agents/events");
    await emitAgentEvent({
      orgId,
      type: "interview.missed",
      subjectType: "application",
      subjectId: app,
      actorUserId: null,
      payload: { level: 1, outcome: "cancelled" },
    });
    await reject([56, 57]);
    const [{ n, u }] = (await db.execute(
      sql`select count(*) filter (where type = 'interview.panel_times_rejected')::int n,
                 count(*) filter (where type = 'interview.time_unagreed')::int u
            from agent_events where subject_id = ${app}`,
    )) as unknown as { n: number; u: number }[];
    expect(n).toBe(2); // the coordinator was asked again
    expect(u).toBe(0); // not stopped
  });

  test("a same-day time the sole panellist suggests still goes to the candidate", async () => {
    // A real round: the candidate is at L1 with nothing else live there.
    await freeLevel(app, 1);
    await db.execute(sql`update applications set stage = 'l1' where id = ${app}`);
    await db.execute(sql`delete from round_negotiations where application_id = ${app}`);
    const r = await offers.offerSlotsCore(
      orgId,
      { userId, runId: null },
      {
        applicationId: app,
        level: 1,
        interviewerEmail: lead,
        slots: [inDays(40, 9).toISOString(), inDays(41, 9).toISOString()],
        durationMins: 60,
        mode: "online",
      },
    );
    const tok = await tokensOf(r.offerId);
    // 7 hours away: under the 12-hour planning lead, over the 2-hour pick lead.
    const soon = new Date(Math.ceil((Date.now() + 7 * 3600_000) / 900_000) * 900_000).toISOString();
    await conf.answerConfirmation(tok[lead]!, { accept: false, okSlots: [], suggestedAt: soon });
    const o = await offerOf(r.offerId);
    expect(o.status).toBe("offered");
    expect(o.slots.map((x) => Date.parse(x))).toEqual([Date.parse(soon)]);
    expect(o.linkEmailedAt).not.toBeNull();

    // The candidate takes it: the panel's own time is their yes, so the
    // candidate's invite goes out without asking the panel again.
    await offers.chooseSlot(o.token, soon);
    const [b] = (await db.execute(
      sql`select k.state from interview_confirmations k
            join interview_slot_offers x on x.interview_id = k.interview_id
           where x.id = ${r.offerId} and k.party = 'panelist' and k.state <> 'superseded'`,
    )) as unknown as { state: string }[];
    expect(b?.state).toBe("accepted");
    // The round's live record followed each step: proposed → panel agreed
    // (candidate offered the panel's time) → booked, waiting on the candidate.
    const { roundNegotiations } = await import("../drizzle/schema");
    const [n] = await db
      .select()
      .from(roundNegotiations)
      .where(and(eq(roundNegotiations.applicationId, app), eq(roundNegotiations.level, 1)));
    expect(n?.history.map((h) => h.status)).toEqual(["proposed", "panel_agreed", "closed"]);
    await db.execute(sql`update applications set stage = 'shortlisted' where id = ${app}`);
    expect(n?.commitment).toBe(4);
    expect(n?.scheduledAt?.getTime()).toBe(Date.parse(soon));
  });

  test("a past or too-near suggested time is refused with a reason and nothing is saved", async () => {
    await freeLevel(app, 1);
    await db.execute(sql`update applications set stage = 'l1' where id = ${app}`);
    await db.execute(sql`delete from round_negotiations where application_id = ${app}`);
    const r = await offers.offerSlotsCore(
      orgId,
      { userId, runId: null },
      {
        applicationId: app,
        level: 1,
        interviewerEmail: lead,
        slots: [inDays(40, 9).toISOString(), inDays(41, 9).toISOString()],
        durationMins: 60,
        mode: "online",
      },
    );
    const tok = await tokensOf(r.offerId);
    const pageLead = (await conf.publicConfirmation(tok[lead]!))?.suggestLeadHours;
    expect(pageLead).toBe(2);
    const stateOf = async () =>
      (
        (await db.execute(
          sql`select state, suggested_at from interview_confirmations
               where offer_id = ${r.offerId} and party = 'panelist'`,
        )) as unknown as { state: string; suggested_at: Date | null }[]
      )[0];

    // 10 Dec case: 19:00 suggested at 22:47 — already past.
    const past = new Date(Date.now() - 3 * 3600_000).toISOString();
    const a = await conf.answerConfirmation(tok[lead]!, {
      accept: false,
      okSlots: [],
      suggestedAt: past,
    });
    expect(a).toMatchObject({ ok: false });
    expect(a.ok ? "" : a.error).toMatch(/already passed.*Nothing was sent/);
    expect(await stateOf()).toMatchObject({ state: "pending", suggested_at: null });

    // An hour and a half away: under the 2-hour lead the candidate needs.
    const near = new Date(Date.now() + 90 * 60_000).toISOString();
    const b = await conf.answerConfirmation(tok[lead]!, {
      accept: false,
      okSlots: [],
      suggestedAt: near,
    });
    expect(b.ok ? "" : b.error).toMatch(/under 2 hours away.*Nothing was sent/);
    expect(await stateOf()).toMatchObject({ state: "pending", suggested_at: null });
    expect((await offerOf(r.offerId)).status).toBe("offered");
    await db.execute(sql`update applications set stage = 'shortlisted' where id = ${app}`);
  });

  test("silence is never a yes (pure)", () => {
    const t = ["2026-12-03T05:00:00.000Z"];
    expect(conf.panelAgreed([{ party: "panelist", state: "lapsed" }])).toBe(false);
    expect(
      conf.commonTimes(t, [
        { party: "panelist", state: "accepted", okSlots: null },
        { party: "panelist", state: "lapsed", okSlots: null },
      ]),
    ).toEqual([]);
  });

  test("a silent panelist on a booked round: a stand-in is asked for, the invite stays held", async () => {
    await freeLevel(app, 1);
    const r = await scheduleInterviewCore(
      { orgId, actor: "Madhu" },
      {
        applicationId: app,
        level: 1,
        interviewer: "Priya",
        interviewerEmail: lead,
        scheduledAt: inDays(33, 7).toISOString(),
        durationMins: 60,
        mode: "online",
      },
    );
    const id = r.interviewId!;
    await db
      .update(interviewConfirmations)
      .set({ createdAt: new Date(Date.now() - 3 * 3600_000) })
      .where(
        and(
          eq(interviewConfirmations.interviewId, id),
          eq(interviewConfirmations.party, "panelist"),
        ),
      );
    await conf.sweepPanelAnswers(orgId);
    const { agentEvents } = await import("../drizzle/schema");
    const evs = await db
      .select({ payload: agentEvents.payload })
      .from(agentEvents)
      .where(
        and(eq(agentEvents.orgId, orgId), eq(agentEvents.type, "interview.panellist_unavailable")),
      );
    expect(evs.some((e) => (e.payload as { interviewId?: string }).interviewId === id)).toBe(true);
    expect((await conf.confirmationsFor(orgId, [id]))[id]?.inviteHeld).toBe(true);
    // Once handled, the sweep leaves it alone.
    const before = evs.length;
    await conf.sweepPanelAnswers(orgId);
    const after = await db
      .select({ id: agentEvents.id })
      .from(agentEvents)
      .where(
        and(eq(agentEvents.orgId, orgId), eq(agentEvents.type, "interview.panellist_unavailable")),
      );
    expect(after).toHaveLength(before);
  });
});
