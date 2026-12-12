/**
 * Request-scoped organisation for Postgres row-level security
 * (docs/security/rls-design.md).
 *
 * Tenant middleware runs the handler inside `withOrg(orgId, …)`. While an org
 * is in scope, every statement the app's `db` issues runs in a short
 * transaction that first sets the transaction-local `app.org_id`, which the
 * RLS policies read. The setting resets at commit, so a pooled connection
 * never carries one tenant's id into another request.
 *
 * The app's own `eq(table.orgId, context.orgId)` predicates stay: RLS is the
 * fail-closed backstop, not a replacement.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const store = new AsyncLocalStorage<{ orgId: string }>();

/** Run `fn` with `orgId` as the database tenant for every query it issues. */
export function withOrg<T>(orgId: string, fn: () => T): T {
  if (!UUID.test(orgId)) throw new Error("Invalid organisation scope.");
  return store.run({ orgId }, () => {
    const out = fn();
    // Drizzle queries are lazy thenables: returned unawaited, they would run
    // when the caller awaits them — outside this scope, with no org. Start
    // them here so they execute inside it.
    if (
      out &&
      typeof (out as { then?: unknown }).then === "function" &&
      !(out instanceof Promise)
    ) {
      return Promise.resolve(out) as T;
    }
    return out;
  });
}

/** The organisation in scope for this async call chain, if any. */
export function currentOrgId(): string | undefined {
  return store.getStore()?.orgId;
}
