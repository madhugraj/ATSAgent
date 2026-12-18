/**
 * Phase 4 server-side scoring rules, pure: weights total 100, a missing
 * must-have holds the candidate (decided in code from the scorer's lists, not
 * by the model's recommendation), and an override needs a reason. The server
 * functions are checked to apply them, and the background scorer to skip
 * closed requisitions and take the in-flight claim.
 * Run: bun test scripts/scoring-rules.test.ts
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";

import { gatedRecommendation } from "../src/lib/matching.server";
import {
  CLOSED_REQUISITION_MESSAGE,
  hasMissingMustHaveFlag,
  matchWeightsProblem,
  missingMustHaveFlag,
  missingMustHaves,
  OVERRIDE_REASON_MIN,
  overrideReasonProblem,
} from "../src/lib/scoring-rules";

const W = { skills: 40, experience: 15, career: 10, impact: 10, education: 10, social: 15 };
const gate = {
  injectionSuspected: false,
  experienceScore: 100,
  levelMismatch: false,
  directionMismatch: false,
  ctcOverBand: false,
};

describe("weights total 100 on the server", () => {
  test("the default weights pass", () => {
    expect(matchWeightsProblem(W)).toBeNull();
  });
  test("a total under or over 100 is refused with the total", () => {
    expect(matchWeightsProblem({ ...W, skills: 30 })).toBe(
      "The weights add up to 90%; they must total 100%.",
    );
    expect(matchWeightsProblem({ ...W, skills: 50 })).toContain("110%");
  });
  test("custom dimensions share the same 100", () => {
    expect(matchWeightsProblem({ ...W, skills: 30 }, [10])).toBeNull();
    expect(matchWeightsProblem(W, [10])).toContain("110%");
  });
  test("a negative, over-100 or broken weight is refused", () => {
    expect(matchWeightsProblem({ ...W, skills: -10, social: 65 })).toContain("between 0 and 100");
    expect(matchWeightsProblem({ ...W, skills: 140 })).toContain("between 0 and 100");
    expect(matchWeightsProblem({ ...W, skills: Number.NaN })).toContain("between 0 and 100");
  });
});

describe("a missing must-have holds the candidate", () => {
  test("a must-have the scorer lists as missing and nothing covers is a gap", () => {
    expect(
      missingMustHaves(["Java", "Kubernetes"], {
        missing: ["Kubernetes"],
        matched: ["Java"],
        candidateSkills: ["Java", "SQL"],
      }),
    ).toEqual(["Kubernetes"]);
  });
  test("a must-have covered by matched or own skills is not a gap, whatever the missing list says", () => {
    expect(missingMustHaves(["Spring"], { missing: ["Spring"], matched: ["Spring Boot"] })).toEqual(
      [],
    );
    expect(
      missingMustHaves(["Java"], { missing: ["java"], matched: [], candidateSkills: ["JAVA"] }),
    ).toEqual([]);
  });
  test("a must-have the scorer did not list as missing is never held", () => {
    expect(missingMustHaves(["Java"], { missing: ["Go"], matched: [] })).toEqual([]);
  });
  test("whole words only: Java is not covered by JavaScript", () => {
    expect(
      missingMustHaves(["Java"], {
        missing: ["Java"],
        matched: [],
        candidateSkills: ["JavaScript"],
      }),
    ).toEqual(["Java"]);
  });
  test("the gate holds a high score with a missing must-have", () => {
    expect(gatedRecommendation(92, gate)).toBe("select");
    expect(gatedRecommendation(92, { ...gate, missingMustHave: true })).toBe("hold");
    // A low score still rejects; the gate never lifts a candidate.
    expect(gatedRecommendation(40, { ...gate, missingMustHave: true })).toBe("reject");
  });
  test("the flag reads back", () => {
    const f = missingMustHaveFlag("Kubernetes");
    expect(f.startsWith("Missing must-have: Kubernetes")).toBe(true);
    expect(hasMissingMustHaveFlag(["Other", f])).toBe(true);
    expect(hasMissingMustHaveFlag(["Missing must-haves are fine"])).toBe(false);
  });
});

describe("an override needs a reason", () => {
  test("blank or short reasons are refused", () => {
    expect(overrideReasonProblem(null)).toContain("Give a reason");
    expect(overrideReasonProblem("   ")).toContain("Give a reason");
    expect(overrideReasonProblem("ok")).toContain(`${OVERRIDE_REASON_MIN} characters`);
  });
  test("a real reason passes", () => {
    expect(overrideReasonProblem("Strong referral; spoke with them yesterday")).toBeNull();
  });
});

describe("the server functions apply the rules", () => {
  const fns = readFileSync(new URL("../src/lib/matching.functions.ts", import.meta.url), "utf8");
  const auto = readFileSync(new URL("../src/lib/autoscore.server.ts", import.meta.url), "utf8");

  test("matchJdToCv and matchPipeline check weights and closed requisitions before scoring", () => {
    expect(fns).toContain("matchWeightsProblem(");
    expect(fns).toContain('r.status === "closed"');
    expect(fns.match(/await scoringSetup\(/g)?.length).toBe(2);
  });
  test("persistMatchResult refuses a closed requisition and recomputes must-have gaps", () => {
    expect(fns.slice(fns.indexOf("export const persistMatchResult"))).toContain(
      "persistMatchCore(context.orgId, data)",
    );
    const persist = readFileSync(
      new URL("../src/lib/match-persist.server.ts", import.meta.url),
      "utf8",
    );
    expect(persist).toContain('application.requisitionStatus === "closed"');
    expect(persist).toContain("missingMustHaves(mustHave");
    expect(persist).toContain("missingMustHave: gaps.length > 0");
  });
  test("saveRecruiterOverride requires a reason and audits it", () => {
    const override = fns.slice(fns.indexOf("export const saveRecruiterOverride"));
    expect(override).toContain("overrideReasonProblem(data.reason)");
    expect(override).toContain('action: "match_score.override"');
  });
  test("scoring runs take the in-flight claim", () => {
    expect(fns).toContain("withScoringClaim(context.orgId, applicationId");
    // The bulk run scores and saves each row inside the claim (match-persist.server.ts).
    expect(fns).toContain("scoreAndSaveRow(");
    const persist = readFileSync(
      new URL("../src/lib/match-persist.server.ts", import.meta.url),
      "utf8",
    );
    expect(persist).toContain("withScoringClaim(orgId, applicationId");
    expect(auto).toContain("claimScoring(opts.orgId, app.id)");
    expect(auto).toContain("releaseScoring(opts.orgId, app.id)");
  });
  test("the background scorer skips closed requisitions", () => {
    expect(auto).toContain('ne(requisitions.status, "closed")');
  });
  test("the closed message tells the person what to do", () => {
    expect(CLOSED_REQUISITION_MESSAGE).toContain("Reopen it");
  });
});
