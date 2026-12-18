/**
 * TC-64: candidate meta lines are built from the parts that have a value, so a
 * missing or blank location never leaves "· ·" behind.
 *
 * Run: bun test scripts/meta-line.test.ts
 */
import { describe, expect, test } from "bun:test";

import { metaLine } from "../src/lib/meta-line";

describe("metaLine", () => {
  test("skips missing and blank parts", () => {
    expect(metaLine(["Engineer", null, "5 yrs"])).toBe("Engineer · 5 yrs");
    expect(metaLine(["Engineer", "   ", "5 yrs"])).toBe("Engineer · 5 yrs");
    expect(metaLine(["", undefined, false])).toBe("");
    expect(metaLine(["Chennai", "", " Pune "])).toBe("Chennai · Pune");
  });
  test("keeps numbers, including zero", () => {
    expect(metaLine([0, "yrs"], " ")).toBe("0 yrs");
  });
});
