/**
 * Matching page numbers (recruiter test TC-31): the pool panel's counters are
 * the role's ranking funnel and appear only for a ranked role; an unranked role
 * says so, and the applicants scored on the page are counted beside In pipeline.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";

const page = readFileSync("src/routes/matching.tsx", "utf8");

describe("matching page counters", () => {
  test("an unranked role shows a note, not a funnel of zeros", () => {
    expect(page).toContain("evidence.data && !evidence.data.run ?");
    expect(page).toContain("Not ranked yet: the pool ranking runs once this role is approved");
    const note = page.indexOf("evidence.data && !evidence.data.run ?");
    const stats = page.indexOf("<MatchFunnelStats");
    expect(note).toBeGreaterThan(-1);
    expect(stats).toBeGreaterThan(note);
  });

  test("In pipeline counts the applicants' own scores at the same bands", () => {
    expect(page).toContain("const pipelineCounts = useMemo(");
    expect(page).toMatch(/v >= 60\).length/);
    expect(page).toMatch(/v >= 75\).length/);
    expect(page).toContain("{pipelineCounts.probable} probable 60+");
  });

  test("the bands match the ranking's fit thresholds", () => {
    const pm = readFileSync("src/server/candidates/profile-match.server.ts", "utf8");
    expect(pm).toMatch(/PROBABLE_FIT = 60\b/);
    expect(pm).toMatch(/STRONG_FIT = 75\b/);
  });
});
