/**
 * Server-only Postgres handles. Every database touch in the app goes through
 * these drizzle clients — the browser never talks to Postgres directly.
 *
 * - `db`: tenant work. While an organisation is in scope (`withOrg`, set by
 *   the tenant middleware) each statement runs in a short transaction that
 *   sets `app.org_id` for row-level security (docs/security/rls-design.md).
 * - `systemDb`: cross-organisation work only (agent scheduler, platform
 *   admin, public-token resolution). Connects as the RLS-bypassing role.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "@db/schema";
import { env } from "./env";
import { orgScopedClient } from "./org-scoped-client";

const globalForDb = globalThis as unknown as {
  __atsiqPgV2?: postgres.Sql;
  __atsiqPgSystem?: postgres.Sql;
};

function connect(url: string, max: number): postgres.Sql {
  return postgres(url, {
    // Serverless-safe defaults are unnecessary here (long-lived node process);
    // cap the pool so many concurrent server fns cannot exhaust connections.
    max,
    idle_timeout: 30,
    connect_timeout: 10,
    // Never leave an auth or page request spinning behind a stale socket.
    // Postgres.js discards the failed connection and the next request opens
    // a fresh one; callers can then return a useful 503 promptly.
    max_lifetime: 60 * 30,
    connection: { statement_timeout: 12_000 },
  });
}

globalForDb.__atsiqPgV2 ??= connect(env.DATABASE_URL, 10);
globalForDb.__atsiqPgSystem ??= env.DATABASE_URL_SYSTEM
  ? connect(env.DATABASE_URL_SYSTEM, 4)
  : globalForDb.__atsiqPgV2;

/** Raw tenant pool. Not org-scoped: only rate limiting (no tenant data) uses it. */
export const sql = globalForDb.__atsiqPgV2;

export const db = drizzle(orgScopedClient(sql, globalForDb.__atsiqPgSystem), { schema });

/** Cross-organisation handle (bypasses RLS). Allow-listed callers only. */
export const systemDb = drizzle(globalForDb.__atsiqPgSystem, { schema });

export type Db = typeof db;

export * as tables from "@db/schema";
