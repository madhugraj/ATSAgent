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
 * `withSystem` is the other scope: cross-organisation work (platform admin,
 * token-gated public pages, cron-driven workers, membership lookups before an
 * org is known, consortium pool reads) runs on the role that bypasses RLS.
 * Its call sites are the allow-list; the innermost scope wins, so tenant
 * middleware inside a system scope still narrows to its org. Statements with
 * neither scope see no tenant rows once policies are enforced.
 *
 * The app's own `eq(table.orgId, context.orgId)` predicates stay: RLS is the
 * fail-closed backstop, not a replacement.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Scope = { orgId: string; system?: never } | { system: true; orgId?: never };

const store = new AsyncLocalStorage<Scope>();

/** Drizzle queries are lazy thenables: start a returned one inside the scope. */
function startInside<T>(fn: () => T): T {
  const out = fn();
  if (out && typeof (out as { then?: unknown }).then === "function" && !(out instanceof Promise)) {
    return Promise.resolve(out) as T;
  }
  return out;
}

/** Run `fn` with `orgId` as the database tenant for every query it issues. */
export function withOrg<T>(orgId: string, fn: () => T): T {
  if (!UUID.test(orgId)) throw new Error("Invalid organisation scope.");
  // A query returned unawaited would otherwise run when the caller awaits it —
  // outside this scope, with no org.
  return store.run({ orgId }, () => startInside(fn));
}

/**
 * Run `fn` as cross-organisation system work (bypasses row-level security).
 * Only for the allow-listed callers named in docs/security/rls-design.md.
 */
export function withSystem<T>(fn: () => T): T {
  return store.run({ system: true }, () => startInside(fn));
}

/** True inside `withSystem` (and not narrowed by a nested `withOrg`). */
export function inSystemScope(): boolean {
  return store.getStore()?.system === true;
}

/** The organisation in scope for this async call chain, if any. */
export function currentOrgId(): string | undefined {
  return store.getStore()?.orgId;
}
