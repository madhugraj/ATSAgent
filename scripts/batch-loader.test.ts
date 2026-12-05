import { expect, test } from "bun:test";

import { batchLoader } from "../src/lib/batch-loader";

test("requests in one tick share one call; each gets its own answer", async () => {
  const calls: string[][] = [];
  const load = batchLoader(async (ids) => {
    calls.push(ids);
    return Object.fromEntries(
      ids.filter((id) => id !== "missing").map((id) => [id, id.toUpperCase()]),
    );
  });
  const out = await Promise.all([load("a"), load("b"), load("a"), load("missing")]);
  expect(out).toEqual(["A", "B", "A", null]);
  expect(calls).toEqual([["a", "b", "missing"]]);
  expect(await load("c")).toBe("C");
  expect(calls).toHaveLength(2);
});

test("batches split at the cap and errors reach every waiter", async () => {
  const sizes: number[] = [];
  const load = batchLoader(async (ids) => {
    sizes.push(ids.length);
    return Object.fromEntries(ids.map((id) => [id, id]));
  }, 2);
  await Promise.all(["1", "2", "3"].map(load));
  expect(sizes).toEqual([2, 1]);
  const failing = batchLoader<string>(async () => {
    throw new Error("down");
  });
  const r = await Promise.allSettled([failing("x"), failing("y")]);
  expect(r.map((x) => x.status)).toEqual(["rejected", "rejected"]);
});
