import { describe, expect, test } from "bun:test";
import { QueryTimeoutError, retryUnlessTimeout, withQueryTimeout } from "../src/lib/query-client";

const ctx = { signal: new AbortController().signal };

describe("query read timeout", () => {
  test("a hung query rejects with QueryTimeoutError", async () => {
    const hung = withQueryTimeout(() => new Promise(() => {}), 20);
    await expect(hung(ctx) as Promise<unknown>).rejects.toBeInstanceOf(QueryTimeoutError);
  });

  test("a normal query resolves untouched", async () => {
    const ok = withQueryTimeout(async () => 42, 1000);
    expect(await (ok(ctx) as Promise<number>)).toBe(42);
  });

  test("the same function is wrapped once", () => {
    const fn = async () => 1;
    expect(withQueryTimeout(fn)).toBe(withQueryTimeout(fn));
  });

  test("timeouts are not retried; other failures retry once", () => {
    expect(retryUnlessTimeout(0, new QueryTimeoutError())).toBe(false);
    expect(retryUnlessTimeout(0, new Error("reset"))).toBe(true);
    expect(retryUnlessTimeout(1, new Error("reset"))).toBe(false);
  });
});
