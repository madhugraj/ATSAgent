/**
 * TC-53: a repeat CV refreshes an existing profile and is not counted as added.
 *
 * Run: bun test scripts/intake-summary.test.ts
 */
import { describe, expect, test } from "bun:test";

import { intakeSummaryText } from "../src/lib/intake-summary";

describe("intakeSummaryText", () => {
  test("counts refreshed profiles apart from new ones", () => {
    expect(intakeSummaryText({ added: 3, refreshed: 1, failed: 1 })).toBe(
      "3 added, 1 existing profile refreshed, 1 failed",
    );
    expect(intakeSummaryText({ added: 0, refreshed: 2, failed: 0 })).toBe(
      "0 added, 2 existing profiles refreshed",
    );
    expect(intakeSummaryText({ added: 4, refreshed: 0, failed: 0 })).toBe("4 added");
  });
});
