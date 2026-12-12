/**
 * Org-scoped postgres-js client for row-level security
 * (docs/security/rls-design.md). Kept apart from `db.ts` so it can be tested
 * against a real database without the app's pool.
 */
import type postgres from "postgres";

import { currentOrgId, inSystemScope } from "./org-scope";
import { recordUnscoped, rlsShadowOn } from "./rls-shadow";

type Params = Parameters<postgres.Sql["unsafe"]>;

/**
 * One statement under an org scope, pipelined on a reserved connection:
 * BEGIN; set_config('app.org_id'); <statement>; COMMIT — one network round
 * trip. If any part fails the COMMIT rolls back and the error is rethrown.
 */
async function scoped(
  base: postgres.Sql,
  orgId: string,
  [query, params, opts]: Params,
  values: boolean,
): Promise<unknown> {
  const conn = await base.reserve();
  try {
    const stmt = conn.unsafe(query, params, opts);
    const settled = await Promise.allSettled([
      conn`begin`,
      conn`select set_config('app.org_id', ${orgId}, true)`,
      values ? stmt.values() : stmt,
      conn`commit`,
    ]);
    const failed = settled.find((s) => s.status === "rejected");
    if (failed) {
      // A failed statement turns the pipelined COMMIT into a rollback; only a
      // COMMIT that itself failed can leave the transaction open.
      if (settled[3]!.status === "rejected") await conn`rollback`.catch(() => undefined);
      throw failed.reason;
    }
    return (settled[2] as PromiseFulfilledResult<unknown>).value;
  } finally {
    conn.release();
  }
}

/**
 * The client drizzle sees. Drizzle's postgres-js session only calls
 * `unsafe(...)` (optionally `.values()`) and `begin(...)`; both pick up the
 * org in scope. Inside `withSystem` they run on `system` (the role that
 * bypasses RLS). Everything else passes through.
 */
export function orgScopedClient(base: postgres.Sql, system: postgres.Sql = base): postgres.Sql {
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === "unsafe") {
        return (...args: Params) => {
          if (inSystemScope()) return system.unsafe(...args);
          const orgId = currentOrgId();
          if (!orgId) {
            if (rlsShadowOn) recordUnscoped(args[0]);
            return target.unsafe(...args);
          }
          return {
            then: (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) =>
              scoped(target, orgId, args, false).then(ok, err),
            values: () => scoped(target, orgId, args, true),
          };
        };
      }
      if (prop === "begin") {
        return (...args: unknown[]) => {
          if (inSystemScope()) return (system.begin as (...a: unknown[]) => unknown)(...args);
          const orgId = currentOrgId();
          const cb = args.pop() as (tx: postgres.TransactionSql) => unknown;
          if (!orgId) {
            const run = rlsShadowOn ? (tx: postgres.TransactionSql) => cb(recordingTx(tx)) : cb;
            return (target.begin as (...a: unknown[]) => unknown)(...args, run);
          }
          return (target.begin as (...a: unknown[]) => unknown)(
            ...args,
            async (tx: postgres.TransactionSql) => {
              await tx`select set_config('app.org_id', ${orgId}, true)`;
              return cb(tx);
            },
          );
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

/** Shadow mode: record statements of an unscoped transaction too. */
function recordingTx(tx: postgres.TransactionSql): postgres.TransactionSql {
  return new Proxy(tx, {
    get(target, prop, receiver) {
      if (prop === "unsafe") {
        return (...args: Params) => {
          recordUnscoped(args[0]);
          return target.unsafe(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}
