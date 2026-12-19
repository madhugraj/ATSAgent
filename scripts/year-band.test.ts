/**
 * A role's experience band reads one way everywhere (src/lib/year-band.ts):
 * "2+ years" is stored as min 2 with a maximum below it, never shown as
 * "2–0 years" and never a filter that drops everyone above the minimum.
 *
 * Run: bun test scripts/year-band.test.ts
 */
import { describe, expect, test } from "bun:test";

import { rankPool } from "../src/lib/shortlist";
import { inYearBand, yearBand, yearBandLabel, yearBandText } from "../src/lib/year-band";

describe("year band", () => {
  test("labels", () => {
    expect(yearBandLabel(4, 8)).toBe("4–8 years");
    expect(yearBandLabel(2, 0)).toBe("2+ years");
    expect(yearBandLabel(2, 0, "yrs")).toBe("2+ yrs");
    expect(yearBandLabel(0, 0)).toBe("0 years");
    expect(yearBandLabel(1, 1)).toBe("1 year");
    expect(yearBandText(5, 5)).toBe("5");
  });
  test("an open band keeps everyone at or above the minimum", () => {
    expect(yearBand(2, 0)).toEqual([2, Infinity]);
    expect(inYearBand(12, 2, 0)).toBe(true);
    expect(inYearBand(1, 2, 0)).toBe(false);
    expect(inYearBand(9, 4, 8)).toBe(false);
    expect(inYearBand(0, 0, 0)).toBe(true);
  });
  test("the pool pre-rank treats a JD that names only a minimum as open-ended", () => {
    const req = {
      must_have_skills: ["NOC"],
      good_to_have_skills: [],
      experience_min: 2,
      experience_max: 0,
      location: "Oberursel",
    };
    const c = (id: string, years: number) =>
      ({
        id,
        full_name: id,
        skills: ["NOC"],
        resume_text: "NOC engineer",
        experience_years: years,
        location: "Oberursel",
      }) as never;
    const ranked = rankPool([c("senior", 9), c("junior", 1)], req as never);
    const senior = ranked.find((r) => r.candidate.id === "senior")!;
    expect(senior.experienceOk).toBe(true);
    expect(ranked[0]!.candidate.id).toBe("senior");
  });
});
