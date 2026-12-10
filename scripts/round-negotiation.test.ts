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
