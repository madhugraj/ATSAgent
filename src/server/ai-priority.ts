/**
 * AI priority (perf plan Phase 6): background drains (CV claims, archive
 * import, pool matching) must not crowd out the AI calls a person or an agent
 * is waiting on. Work started inside `asBulkWork` is "bulk": per organisation
 * at most BULK_SLOTS bulk AI calls run at once in this process, and only
 * BUSY_BULK_SLOTS while that organisation has interactive or agent calls in
 * flight. Interactive calls never wait.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const bulkScope = new AsyncLocalStorage<true>();

export const BULK_SLOTS = 6;
export const BUSY_BULK_SLOTS = 2;

/** Mark everything `fn` starts (awaited or not) as background bulk AI work. */
export function asBulkWork<T>(fn: () => Promise<T>): Promise<T> {
  return bulkScope.run(true, fn);
}

export function isBulkWork(): boolean {
  return bulkScope.getStore() === true;
}

type OrgState = { bulk: number; interactive: number; waiting: (() => void)[] };
const orgs = new Map<string, OrgState>();

function state(orgId: string): OrgState {
  let s = orgs.get(orgId);
  if (!s) orgs.set(orgId, (s = { bulk: 0, interactive: 0, waiting: [] }));
  return s;
}

const limit = (s: OrgState) => (s.interactive > 0 ? BUSY_BULK_SLOTS : BULK_SLOTS);

function wakeBulk(orgId: string, s: OrgState) {
  while (s.waiting.length && s.bulk < limit(s)) {
    s.bulk++;
    s.waiting.shift()!();
  }
  if (!s.bulk && !s.interactive && !s.waiting.length) orgs.delete(orgId);
}

/** Run one AI provider call under the organisation's priority rules. */
export async function withAiPriority<T>(orgId: string | null | undefined, fn: () => Promise<T>) {
  if (!orgId) return fn();
  const s = state(orgId);
  if (!isBulkWork()) {
    s.interactive++;
    try {
      return await fn();
    } finally {
      s.interactive--;
      wakeBulk(orgId, s);
    }
  }
  if (s.bulk < limit(s)) s.bulk++;
  else await new Promise<void>((resolve) => s.waiting.push(resolve));
  try {
    return await fn();
  } finally {
    s.bulk--;
    wakeBulk(orgId, s);
  }
}

/** Tests only. */
export function aiPrioritySnapshot(orgId: string) {
  const s = orgs.get(orgId);
  return s ? { bulk: s.bulk, interactive: s.interactive, waiting: s.waiting.length } : null;
}
