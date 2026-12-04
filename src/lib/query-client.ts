import { QueryClient } from "@tanstack/react-query";

/**
 * A page read must never spin forever: a pod restarted or stalled mid-request
 * held the candidate page on "Loading…" indefinitely (2026-12-04 demo). Every
 * query gets this ceiling; mutations (AI actions) are not bounded here.
 */
export const QUERY_TIMEOUT_MS = 45_000;

export class QueryTimeoutError extends Error {
  constructor() {
    super("The request took too long. Please try again.");
    this.name = "QueryTimeoutError";
  }
}

type AnyQueryFn = (ctx: { signal: AbortSignal }) => unknown;

const wrapped = new WeakMap<AnyQueryFn, AnyQueryFn>();

/** Race a query function against the ceiling, keeping one wrapper per function. */
export function withQueryTimeout<F extends AnyQueryFn>(fn: F, ms = QUERY_TIMEOUT_MS): F {
  const hit = wrapped.get(fn);
  if (hit) return hit as F;
  const timed: AnyQueryFn = (ctx) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new QueryTimeoutError()), ms);
      Promise.resolve()
        .then(() => fn(ctx))
        .then(resolve, reject)
        .finally(() => clearTimeout(timer));
    });
  wrapped.set(fn, timed);
  return timed as F;
}

/** QueryClient whose every query function carries the read timeout. */
export class TimedQueryClient extends QueryClient {
  override defaultQueryOptions: QueryClient["defaultQueryOptions"] = (options) => {
    const opts = super.defaultQueryOptions(options);
    const fn = opts.queryFn as unknown;
    if (typeof fn === "function") {
      Object.assign(opts, { queryFn: withQueryTimeout(fn as AnyQueryFn) });
    }
    return opts;
  };
}

/** One retry for transient failures; a timeout already waited long enough. */
export const retryUnlessTimeout = (failureCount: number, error: unknown) =>
  !(error instanceof QueryTimeoutError) && failureCount < 1;
