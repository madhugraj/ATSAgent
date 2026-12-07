/**
 * Meaning links: a full relink is put off while a build is still adding
 * concepts and runs once when the queues are empty (or after two hours)
 * — src/server/thesaurus/meaning.server.ts relinkPlan.
 */
import { describe, expect, test } from "bun:test";

import { relinkPlan } from "../src/server/thesaurus/meaning.server";

const now = Date.parse("2026-12-07T08:00:00Z");
const ago = (min: number) => new Date(now - min * 60_000);

describe("relinkPlan", () => {
  test("nothing new and nothing owed: no full relink", () => {
    expect(relinkPlan({ changed: false, due: null, settled: true, now })).toEqual({
      full: false,
      due: null,
    });
  });
  test("new concepts, queues empty: relink everything now (as before)", () => {
    expect(relinkPlan({ changed: true, due: null, settled: true, now }).full).toBe(true);
  });
  test("new concepts mid-build: put off, and noted from now", () => {
    const p = relinkPlan({ changed: true, due: null, settled: false, now });
    expect(p.full).toBe(false);
    expect(p.due!.getTime()).toBe(now);
  });
  test("still building: the first due time is kept, not moved forward", () => {
    const p = relinkPlan({ changed: true, due: ago(30), settled: false, now });
    expect(p).toEqual({ full: false, due: ago(30) });
  });
  test("owed and the queues have emptied: relink now, even with nothing new this tick", () => {
    expect(relinkPlan({ changed: false, due: ago(10), settled: true, now }).full).toBe(true);
  });
  test("owed for two hours: relink even while the build goes on", () => {
    expect(relinkPlan({ changed: true, due: ago(120), settled: false, now }).full).toBe(true);
    expect(relinkPlan({ changed: true, due: ago(119), settled: false, now }).full).toBe(false);
  });
});
