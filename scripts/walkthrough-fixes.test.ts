/**
 * Fixes from the browser walkthrough of the recruiter-test fixes (2026-12-18):
 * Shortlists rows wrap on a phone, hidden pay never reads as ₹0, unscored
 * applicants stay listed on the matching page, and a bulk run or a pool
 * ranking that achieves nothing says why.
 *
 * Run: bun test scripts/walkthrough-fixes.test.ts
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { budgetLabel } from "../src/lib/pay-visibility";
import { failureReasonNote, notRankedLabel, rankingProblem } from "../src/lib/shortlist";

const read = (p: string) => readFileSync(p, "utf8");

describe("hidden or missing pay is never shown as ₹0", () => {
  const fmt = (n: number) => `₹${n}`;
  test("hidden pay says Hidden", () => {
    expect(budgetLabel({ budget_ctc: null, pay_hidden: true }, fmt)).toBe("Hidden");
  });
  test("no budget says Not set", () => {
    expect(budgetLabel({ budget_ctc: "0.00" }, fmt)).toBe("Not set");
    expect(budgetLabel({ budget_ctc: null }, fmt)).toBe("Not set");
  });
  test("a budget is formatted", () => {
    expect(budgetLabel({ budget_ctc: "2500000" }, fmt)).toBe("₹2500000");
  });
  test("the list card and detail header use it", () => {
    expect(read("src/routes/requisitions.index.tsx")).toContain("budgetLabel(r,");
    expect(read("src/routes/requisitions.$id.tsx")).toContain("budgetLabel(r,");
    expect(read("src/routes/ijp.tsx")).toContain("budgetLabel(r,");
    expect(read("src/components/RolePeek.tsx")).toContain("budgetLabel(r,");
  });
});

describe("a run that does nothing says why", () => {
  test("one shared reason is quoted; mixed reasons name the most common", () => {
    expect(failureReasonNote([])).toBe("");
    expect(
      failureReasonNote(["No AI model key saved. Add one.", "No AI model key saved. Add one."]),
    ).toBe(" Reason: No AI model key saved. Add one.");
    expect(failureReasonNote(["A", "B", "B"])).toBe(" Most common reason (2): B.");
  });
  test("the bulk toast carries the reasons", () => {
    const page = read("src/routes/matching.tsx");
    expect(page).toContain("failReasons.push(row.message)");
    expect(page).toContain("failureReasonNote(failReasons)");
  });
  test("ranking codes read as plain sentences", () => {
    expect(rankingProblem(null)).toBeNull();
    expect(rankingProblem("no_profile")).toContain("no requirement profile");
    // Stale once the role is approved again; the page's refusal covers unapproved roles.
    expect(rankingProblem("not_approved")).toBeNull();
    expect(rankingProblem("spend_cap")).toContain("spend cap");
    expect(rankingProblem("run_failed")).toContain("Try Re-rank again");
  });
  test("the job keeps the reason and the page shows it", () => {
    expect(read("src/server/candidates/profile-match.server.ts")).toContain(
      "else 'no_profile' end",
    );
    expect(read("src/lib/shortlist.functions.ts")).toContain("rankingProblem(run.lastError)");
    expect(read("src/routes/shortlists.$requisitionId.tsx")).toContain("q.data.run.problem");
  });
  test("a closed role is not promised a ranking once approved", () => {
    expect(notRankedLabel("closed")).toBe("not ranked · role closed");
    expect(read("src/routes/matching.tsx")).toContain(
      "this role is closed, so the pool is not ranked",
    );
  });
});

describe("unscored applicants stay listed", () => {
  test("the score floor only filters rows that have a score", () => {
    const page = read("src/routes/matching.tsx");
    expect(page).toContain("if (floor && shown != null && shown < floor) return false;");
  });
});

describe("Shortlists rows wrap on a phone", () => {
  test("details keep a minimum width and the actions wrap", () => {
    const page = read("src/routes/shortlists.$requisitionId.tsx");
    expect(page).toContain('className="min-w-0 flex-1 basis-64 space-y-1.5"');
    expect(page).toContain('<div className="flex flex-wrap items-center gap-1">');
  });
});
