import { expect, test } from "bun:test";

import { runTimeSplit, spanLabel } from "../src/lib/agent-run-time";

const t = (min: number) => new Date(Date.UTC(2026, 11, 5, 9, min)).toISOString();

test("approval waits are counted apart from the agent's own work", () => {
  const split = runTimeSplit([
    { kind: "model", durationMs: 4_000, at: t(0) },
    { kind: "tool", durationMs: 20_000, at: t(1) },
    // The agent asked; a person approved 2 h later.
    { kind: "decision", durationMs: 0, at: t(121) },
    { kind: "tool", durationMs: 6_000, at: t(122) },
  ]);
  expect(split).toEqual({ workingMs: 30_000, waitingMs: 120 * 60_000 });
});

test("span labels", () => {
  expect(spanLabel(45_000)).toBe("45 s");
  expect(spanLabel(185_000)).toBe("3 min 5 s");
  expect(spanLabel(130 * 60_000)).toBe("2 h 10 min");
  expect(spanLabel(76 * 3_600_000)).toBe("3 d 4 h");
});
