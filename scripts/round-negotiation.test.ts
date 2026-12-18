/**
 * Round negotiations (src/lib/round-negotiation.server.ts, N1): the live
 * record's status, commitment and next step derived from offers, answers,
 * bookings and the coordinator's stop.
 * Run: bun --env-file=.env.local test scripts/round-negotiation.test.ts
 */
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");

import { describe, expect, test } from "bun:test";

const { deriveNegotiation } = await import("../src/lib/round-negotiation.server");

const now = Date.parse("2026-12-10T10:00:00Z");
const H = 3600_000;
const offer = (o: Record<string, unknown> = {}) =>
  ({
    id: "o1",
    status: "offered",
    slots: ["2026-12-11T04:00:00.000Z"],
    createdAt: new Date(now - H),
    expiresAt: new Date(now + 10 * H),
    linkEmailedAt: null,
    ...o,
  }) as never;
const conf = (o: Record<string, unknown>) =>
  ({
    party: "panelist",
    email: "p@x",
    state: "pending",
    suggestedAt: null,
    respondedAt: null,
    scheduledAt: null,
    createdAt: new Date(now - H),
    ...o,
  }) as never;
const round = (o: Record<string, unknown> = {}) =>
  ({
    id: "i1",
    status: "scheduled",
    scheduledAt: new Date(now + 20 * H),
    createdAt: new Date(now - H),
    ...o,
  }) as never;
const base = {
  stage: "l2",
  roleOpen: true,
  level: 2,
  offer: null,
  offerConfs: [],
  round: null,
  roundConfs: [],
  call: null,
  stoppedAt: null,
  missedAt: null,
  now,
};

describe("deriveNegotiation", () => {
  test("an offer that lapsed just now: the coordinator gets its 2 hours from the lapse, not from the offer", () => {
    const d = deriveNegotiation({
      ...base,
      offer: offer({
        status: "expired",
        createdAt: new Date(now - 26 * H),
        expiresAt: new Date(now - 60_000),
      }),
      offerConfs: [conf({ state: "accepted", respondedAt: new Date(now - 25 * H) })],
    });
    expect(d.status).toBe("seeking");
    expect(d.nextStepDue!.getTime()).toBe(now - 60_000 + 2 * H);
  });

  test("a cancelled round with a newer offer carries no booked time", () => {
    const d = deriveNegotiation({
      ...base,
      round: round({ status: "cancelled", createdAt: new Date(now - 5 * H) }),
      offer: offer(),
      offerConfs: [conf({})],
    });
    expect(d.interviewId).toBeNull();
    expect(d.scheduledAt).toBeNull();
    expect(d.offerId).not.toBeNull();
  });

  test("nothing booked or offered: seeking, the coordinator's move", () => {
    const d = deriveNegotiation({ ...base, missedAt: new Date(now - H) });
    expect(d).toMatchObject({
      status: "seeking",
      commitment: 0,
      nextStep: "coordinator offers times",
    });
  });

  test("times offered, panel not answered: proposed, the panel's move within 2 hours", () => {
    const d = deriveNegotiation({ ...base, offer: offer(), offerConfs: [conf({})] });
    expect(d).toMatchObject({ status: "proposed", commitment: 1 });
    expect(d.nextStepDue!.getTime()).toBe(now + H);
    expect(d.candidate.state).toBe("not told");
  });

  test("panel agreed and the candidate was contacted: the candidate's move until expiry", () => {
    const d = deriveNegotiation({
      ...base,
      offer: offer({ linkEmailedAt: new Date(now) }),
      offerConfs: [conf({ state: "declined", suggestedAt: new Date("2026-12-11T04:00:00Z") })],
    });
    expect(d).toMatchObject({
      status: "panel_agreed",
      commitment: 2,
      nextStep: "candidate picks a time",
    });
    expect(d.panel[0]!.suggestedAt).toBe("2026-12-11T04:00:00.000Z");
  });

  test("booked, panel yet to accept: candidate agreed, the panel's move", () => {
    const r = round();
    const d = deriveNegotiation({
      ...base,
      round: r,
      roundConfs: [
        conf({ scheduledAt: new Date(now + 20 * H) }),
        conf({
          party: "candidate",
          email: "c@x",
          state: "accepted",
          scheduledAt: new Date(now + 20 * H),
        }),
      ],
    });
    expect(d).toMatchObject({
      status: "candidate_agreed",
      commitment: 3,
      nextStep: "panel accepts the booked time",
    });
  });

  test("booked and both accepted: closed", () => {
    const at = new Date(now + 20 * H);
    const d = deriveNegotiation({
      ...base,
      round: round(),
      roundConfs: [
        conf({ state: "accepted", scheduledAt: at }),
        conf({ party: "candidate", email: "c@x", state: "accepted", scheduledAt: at }),
      ],
    });
    expect(d).toMatchObject({ status: "closed", commitment: 4, nextStep: null });
  });

  test("the coordinator stopped: handed off to a person", () => {
    const d = deriveNegotiation({
      ...base,
      offer: offer({ status: "cancelled" }),
      stoppedAt: new Date(now),
    });
    expect(d).toMatchObject({ status: "handed_off", nextStep: "a person books the time" });
  });

  test("moved on or role closed: held or abandoned", () => {
    expect(deriveNegotiation({ ...base, stage: "l3" }).status).toBe("abandoned");
    expect(deriveNegotiation({ ...base, roleOpen: false }).status).toBe("abandoned");
    expect(
      deriveNegotiation({ ...base, stage: "l3", round: round({ status: "completed" }) }).status,
    ).toBe("held");
    // Still at the round's stage after it took place (decision pending): held.
    expect(deriveNegotiation({ ...base, round: round({ status: "completed" }) }).status).toBe(
      "held",
    );
  });
});

const { nudgeDue, driveNegotiations, ESCALATE_AFTER_HOURS } =
  await import("../src/lib/round-negotiation-drive.server");

describe("escalation ladder (pure)", () => {
  const rec = (o: Record<string, unknown> = {}) =>
    ({
      status: "seeking",
      nextStepDue: new Date(now - H),
      targetBy: new Date(now + 20 * H),
      nudges: 0,
      nudgedAt: null,
      closedAt: null,
      candidate: {},
      ...o,
    }) as never;
  test("not yet due, or closed: nothing", () => {
    expect(nudgeDue(rec({ nextStepDue: new Date(now + H) }), now)).toBeNull();
    expect(nudgeDue(rec({ closedAt: new Date(now) }), now)).toBeNull();
  });
  test("rung 1 is the step's own owner acting again", () => {
    expect(nudgeDue(rec(), now)).toEqual({ rung: 1, act: "ask_coordinator" });
    expect(nudgeDue(rec({ status: "panel_agreed", candidate: { via: "email" } }), now)).toEqual({
      rung: 1,
      act: "call_candidate",
    });
    expect(nudgeDue(rec({ status: "panel_agreed", candidate: { via: "call" } }), now)).toEqual({
      rung: 1,
      act: "tell_desk",
    });
    expect(nudgeDue(rec({ status: "handed_off" }), now)).toEqual({ rung: 1, act: "tell_owner" });
  });
  test("rung 2 only after the escalation wait, even past the target; then daily", () => {
    const one = { nudges: 1, nudgedAt: new Date(now - H) };
    expect(nudgeDue(rec(one), now)).toBeNull();
    expect(
      nudgeDue(rec({ ...one, nudgedAt: new Date(now - ESCALATE_AFTER_HOURS * H) }), now),
    ).toEqual({
      rung: 2,
      act: "tell_owner",
    });
    // 12 Dec: rung 1 and rung 2 fired 0.3 s apart because the target had passed.
    expect(
      nudgeDue(
        rec({ ...one, nudgedAt: new Date(now - 1000), targetBy: new Date(now - 86_400_000) }),
        now,
      ),
    ).toBeNull();
    expect(nudgeDue(rec({ nudges: 2, nudgedAt: new Date(now - 23 * H) }), now)).toBeNull();
    expect(nudgeDue(rec({ nudges: 2, nudgedAt: new Date(now - 24 * H) }), now)?.rung).toBe(3);
  });
});

describe("escalation ladder on a real round", () => {
  test("an overdue round asks the coordinator, then tells the decider, once per rung", async () => {
    const { db } = await import("../src/server/db");
    const { sql } = await import("drizzle-orm");
    const s = await import("../drizzle/schema");
    const { refreshNegotiation } = await import("../src/lib/round-negotiation.server");
    const { emitAgentEvent } = await import("../src/server/agents/events");
    const stamp = Date.now();
    const [org] = await db
      .insert(s.organizations)
      .values({ name: "Ladder", slug: `ladder-${stamp}`, status: "active" })
      .returning({ id: s.organizations.id });
    const orgId = org!.id;
    const [u] = await db
      .insert(s.users)
      .values({ email: `raiser-${stamp}@x.test` })
      .returning({ id: s.users.id });
    try {
      const [req] = await db
        .insert(s.requisitions)
        .values({
          orgId,
          code: `LD${stamp}`,
          title: "AI Intern",
          status: "approved",
          createdBy: u!.id,
        } as never)
        .returning({ id: s.requisitions.id });
      const [cand] = await db
        .insert(s.candidates)
        .values({ orgId, fullName: "Stuck Person", email: `stuck-${stamp}@cand.local` })
        .returning({ id: s.candidates.id });
      const [app] = await db
        .insert(s.applications)
        .values({ orgId, requisitionId: req!.id, candidateId: cand!.id, stage: "l2" as never })
        .returning({ id: s.applications.id });
      const appId = app!.id;
      await emitAgentEvent({
        orgId,
        type: "interview.missed",
        subjectType: "application",
        subjectId: appId,
        actorUserId: null,
        payload: { level: 2, outcome: "cancelled" },
      });
      await db.execute(
        sql`update agent_events set created_at = now() - interval '5 hours' where subject_id = ${appId}`,
      );
      const d = await refreshNegotiation(orgId, appId, 2);
      expect(d?.status).toBe("seeking");

      // Rung 1: the coordinator is asked; not twice.
      expect(await driveNegotiations(orgId)).toBe(1);
      expect(await driveNegotiations(orgId)).toBe(0);
      const [{ asked }] = (await db.execute(
        sql`select count(*)::int asked from agent_events where subject_id = ${appId} and type = 'interview.time_needed'`,
      )) as unknown as { asked: number }[];
      expect(asked).toBe(1);

      // Rung 2 after the wait: the decider (the role's raiser here) is e-mailed.
      await db.execute(
        sql`update round_negotiations set nudged_at = now() - interval '3 hours' where application_id = ${appId}`,
      );
      expect(await driveNegotiations(orgId)).toBe(1);
      const mails = (await db.execute(
        sql`select to_email from email_outbox where application_id = ${appId} and idempotency_key like 'negotiation-overdue:%'`,
      )) as unknown as { to_email: string }[];
      expect(mails.map((m) => m.to_email)).toContain(`raiser-${stamp}@x.test`);
      const [n] = await db
        .select()
        .from(s.roundNegotiations)
        .where(sql`application_id = ${appId}`);
      expect(n!.nudges).toBe(2);
      expect(n!.history.some((h) => h.note.startsWith("Overdue (rung 2)"))).toBe(true);

      // A refresh with the same step keeps the ladder; a new step resets it.
      await refreshNegotiation(orgId, appId, 2);
      const [kept] = await db
        .select()
        .from(s.roundNegotiations)
        .where(sql`application_id = ${appId}`);
      expect(kept!.nudges).toBe(2);
    } finally {
      await db.delete(s.organizations).where(sql`id = ${orgId}`);
      await db.delete(s.users).where(sql`id = ${u!.id}`);
    }
  });
});
