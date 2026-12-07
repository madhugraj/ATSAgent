/**
 * Insight building (src/server/insights.server.ts) runs off the request path:
 * the cv-processing cron starts one build and returns at once, instead of
 * holding its request open for minutes while the build runs.
 *
 * One build at a time across every app pod: a Postgres advisory lock taken on
 * its own one-connection client (not the request pool, so the build's lock
 * never takes a connection a page or agent-tick needs). If the pod dies the
 * session ends and the lock goes with it. Without this, the cron's curl gave up
 * at 170 s while the server kept building, and the next run two minutes later
 * started a second build alongside it — stacked builds slowed every query on
 * the shared database (agent-tick p95 1.7 s → 3.3 s on 2026-12-07).
 */
import postgres from "postgres";

import { env } from "./env";
import { log } from "./log";

/** Advisory lock key for insight building (any stable 64-bit number). */
const INSIGHTS_LOCK = 7_316_204_001;

let running: Promise<void> | null = null;

export type InsightStart = "started" | "running here" | "running elsewhere" | "lock failed";

/**
 * Start one insight build in the background unless one is already running
 * here or on another pod. Call inside asBulkWork so its AI calls yield to the
 * ones people wait on. Never throws.
 */
export async function startInsights(
  build: () => Promise<unknown> = async () => (await import("./insights.server")).drainInsights(),
): Promise<InsightStart> {
  if (running) return "running here";
  const lock = postgres(env.DATABASE_URL, {
    max: 1,
    idle_timeout: 0,
    connect_timeout: 10,
    connection: { application_name: "insights-lock" },
  });
  let held = false;
  try {
    const [row] = await lock<
      { ok: boolean }[]
    >`select pg_try_advisory_lock(${INSIGHTS_LOCK}) as ok`;
    held = row?.ok === true;
  } catch (e) {
    log.warn("insights.lock_failed", { error: e as Error });
    await lock.end({ timeout: 5 }).catch(() => undefined);
    return "lock failed";
  }
  if (!held) {
    await lock.end({ timeout: 5 }).catch(() => undefined);
    return "running elsewhere";
  }
  const t0 = Date.now();
  running = (async () => {
    try {
      const out = await build();
      log.info("insights.build_done", {
        duration_ms: Date.now() - t0,
        result: JSON.stringify(out ?? null).slice(0, 500),
      });
    } catch (e) {
      log.warn("insights.build_failed", { error: e as Error, duration_ms: Date.now() - t0 });
    } finally {
      await lock`select pg_advisory_unlock(${INSIGHTS_LOCK})`.catch(() => undefined);
      await lock.end({ timeout: 5 }).catch(() => undefined);
      running = null;
    }
  })();
  return "started";
}

/** For tests: wait for the build this pod started, if any. */
export function insightsSettled(): Promise<void> {
  return running ?? Promise.resolve();
}
