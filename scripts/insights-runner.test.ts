/**
 * Insight building runs off the cron request, one build at a time across pods
 * (src/server/insights-runner.server.ts). Needs DATABASE_URL (advisory locks).
 */
import { describe, expect, test } from "bun:test";
import postgres from "postgres";

import { insightsSettled, startInsights } from "../src/server/insights-runner.server";

const INSIGHTS_LOCK = 7_316_204_001;

describe("startInsights", () => {
  test("starts in the background and returns at once; a second start here is refused", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let ran = 0;
    const t0 = Date.now();
    expect(await startInsights(async () => (ran++, gate))).toBe("started");
    expect(Date.now() - t0).toBeLessThan(5_000); // the caller never waits for the build
    expect(await startInsights(async () => ran++)).toBe("running here");
    release();
    await insightsSettled();
    expect(ran).toBe(1);
  });

  test("another pod holding the lock: refused; free again once it lets go", async () => {
    const other = postgres(process.env["DATABASE_URL"]!, { max: 1 });
    try {
      const [row] = await other<
        { ok: boolean }[]
      >`select pg_try_advisory_lock(${INSIGHTS_LOCK}) as ok`;
      expect(row!.ok).toBe(true);
      let ran = 0;
      expect(await startInsights(async () => ran++)).toBe("running elsewhere");
      expect(ran).toBe(0);
      await other`select pg_advisory_unlock(${INSIGHTS_LOCK})`;
      expect(await startInsights(async () => ran++)).toBe("started");
      await insightsSettled();
      expect(ran).toBe(1);
    } finally {
      await other.end();
    }
  });

  test("a failing build releases the lock for the next run", async () => {
    expect(
      await startInsights(async () => {
        throw new Error("boom");
      }),
    ).toBe("started");
    await insightsSettled();
    expect(await startInsights(async () => null)).toBe("started");
    await insightsSettled();
  });
});
