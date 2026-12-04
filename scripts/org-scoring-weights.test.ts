import { describe, expect, test } from "bun:test";
import { BUILT_IN_WEIGHTS, weightColumns } from "../src/lib/requisitions.server";

describe("weightColumns (org default weights → new requisition)", () => {
  test("no org weights leaves the column defaults", () => {
    expect(weightColumns(null)).toEqual({});
    expect(weightColumns(undefined)).toEqual({});
  });
  test("a valid org split is copied, custom dimensions included", () => {
    const custom = [
      { key: "oss", label: "Open source", hint: "Public repos and merged PRs", weight: 10 },
    ];
    const w = {
      skills: 30,
      experience: 20,
      career: 10,
      impact: 10,
      education: 10,
      social: 10,
      custom,
    };
    expect(weightColumns(w)).toEqual({
      weightSkills: 30,
      weightExperience: 20,
      weightCareer: 10,
      weightImpact: 10,
      weightEducation: 10,
      weightSocial: 10,
      customWeights: custom,
    });
  });
  test("an invalid stored split falls back to the column defaults", () => {
    expect(weightColumns({ ...BUILT_IN_WEIGHTS, skills: 90, custom: [] })).toEqual({});
  });
  test("built-in split matches the requisitions column defaults", () => {
    expect(Object.values(BUILT_IN_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
  });
});
