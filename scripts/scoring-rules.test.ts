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
  sameSkill,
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
  test("a must-have the scorer's matched skills do not cover is a gap", () => {
    expect(
      missingMustHaves(["Java", "Kubernetes"], {
        missing: ["Kubernetes"],
        matched: ["Java"],
      }),
    ).toEqual(["Kubernetes"]);
  });
  test("a must-have covered by matched skills is not a gap, whatever the missing list says", () => {
    expect(missingMustHaves(["Spring"], { missing: ["Spring"], matched: ["Spring Boot"] })).toEqual(
      [],
    );
    expect(missingMustHaves(["Spring Boot"], { missing: [], matched: ["Spring"] })).toEqual([]);
    expect(
      missingMustHaves(["Kubernetes"], { missing: [], matched: ["Kubernetes (EKS)"] }),
    ).toEqual([]);
  });
  // Changed deliberately (NEW-R2 B2): the candidate's own parsed skills list
  // used to count as cover, so keyword stuffing cleared the hold. Only the
  // scorer's evidence-based matched skills cover a must-have now, and a
  // must-have the scorer neither matched nor listed as missing is a gap too.
  test("keyword stuffing: a skill only listed on the CV never clears the hold", () => {
    expect(missingMustHaves(["Java"], { missing: ["java"], matched: [] })).toEqual(["Java"]);
    // The old candidateSkills cover is gone from the contract entirely.
    expect(missingMustHaves(["Java"], { missing: ["Go"], matched: [] })).toEqual(["Java"]);
  });
  test("whole words only: Java is not covered by JavaScript", () => {
    expect(missingMustHaves(["Java"], { missing: ["Java"], matched: ["JavaScript"] })).toEqual([
      "Java",
    ]);
  });
  test("a generic stem does not cover a longer, specific must-have", () => {
    expect(
      missingMustHaves(["SQL Server Administration"], { missing: [], matched: ["SQL"] }),
    ).toEqual(["SQL Server Administration"]);
    // But evidence naming the must-have inside a longer phrase does.
    expect(missingMustHaves(["SQL"], { missing: [], matched: ["SQL Server"] })).toEqual([]);
  });
});

describe("skill equivalence uses an explicit alias table (TC-7)", () => {
  test.each([
    ["K8s", "Kubernetes"],
    ["k8s", "kubernetes"],
    ["JS", "JavaScript"],
    ["TS", "TypeScript"],
    ["Postgres", "PostgreSQL"],
    ["GCP", "Google Cloud"],
    ["AWS Lambda", "AWS"],
  ])("%s covers %s", (have, need) => {
    expect(sameSkill(have, need)).toBe(true);
    expect(missingMustHaves([need], { missing: [need], matched: [have] })).toEqual([]);
  });
  test.each([
    ["SQL", "SQL Server Administration"],
    ["Java", "JavaScript"],
    ["JavaScript", "Java"],
    ["TS", "Kubernetes"],
    ["Spring", "Spring Cloud Data Flow"],
  ])("%s does not cover %s", (have, need) => {
    expect(sameSkill(have, need)).toBe(false);
  });
  test("a specific name still covers its two-word framework", () => {
    expect(sameSkill("Spring", "Spring Boot")).toBe(true);
  });
});

describe("a gate holds the candidate, whatever the score", () => {
  test("the gate holds a high score with a missing must-have", () => {
    expect(gatedRecommendation(92, gate)).toBe("select");
    expect(gatedRecommendation(92, { ...gate, missingMustHave: true })).toBe("hold");
    // Changed deliberately (TC-32): a low score with a missing must-have used
    // to read "reject" while its flag said "held for a person". A gate that
    // fires now holds at any score; only a gate-free low score is rejected.
    expect(gatedRecommendation(40, { ...gate, missingMustHave: true })).toBe("hold");
    expect(gatedRecommendation(10, { ...gate, injectionSuspected: true })).toBe("hold");
    expect(gatedRecommendation(40, { ...gate, ctcOverBand: true })).toBe("hold");
    expect(gatedRecommendation(40, { ...gate, levelMismatch: true })).toBe("hold");
    expect(gatedRecommendation(40, { ...gate, directionMismatch: true })).toBe("hold");
    expect(gatedRecommendation(40, gate)).toBe("reject");
    expect(gatedRecommendation(65, gate)).toBe("hold");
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

describe("a lost matched list does not hold everyone (review finding)", () => {
  test("both lists empty, or no matched list beside a good skills score: only reported gaps hold", () => {
    expect(missingMustHaves(["Java", "Kafka"], { missing: [], matched: [] })).toEqual([]);
    expect(
      missingMustHaves(["Java", "Kafka"], { missing: ["Kafka"], matched: [], skillsScore: 80 }),
    ).toEqual(["Kafka"]);
  });
  test("no matched list and a low skills score: every unevidenced must-have holds", () => {
    expect(
      missingMustHaves(["Java", "Kafka"], { missing: ["Kafka"], matched: [], skillsScore: 20 }),
    ).toEqual(["Java", "Kafka"]);
  });
  test("with a matched list, an unevidenced must-have still holds", () => {
    expect(missingMustHaves(["Java", "Kafka"], { missing: [], matched: ["Java"] })).toEqual([
      "Kafka",
    ]);
  });
});
