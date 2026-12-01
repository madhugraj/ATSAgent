import { expect, test } from "bun:test";

import { experienceFromJobs, parseJobDate } from "../src/lib/experience-years";

const NOW = new Date(Date.UTC(2026, 11, 1));

test("date formats the parser meets", () => {
  const y = (s: string) => parseJobDate(s, false, NOW)?.toISOString().slice(0, 7);
  expect(y("03/2010")).toBe("2010-03");
  expect(y("2013-07")).toBe("2013-07");
  expect(y("24.10.2022")).toBe("2022-10");
  expect(y("May 2021")).toBe("2021-05");
  expect(y("September 2011")).toBe("2011-09");
  expect(y("Mär 2019")).toBe("2019-03");
  expect(y("2018")).toBe("2018-01");
  expect(parseJobDate("2018", true, NOW)?.toISOString().slice(0, 7)).toBe("2018-12");
  expect(y("Present")).toBe("2026-12");
  expect(y("heute")).toBe("2026-12");
  expect(y("?")).toBeUndefined();
});

test("a continuous career since 03/2010 is about 16.7 years (MGCV 1336)", () => {
  expect(
    experienceFromJobs(
      [
        { start: "03/2021", end: "02/2026" },
        { start: "02/2015", end: "02/2021" },
        { start: "07/2012", end: "02/2015" },
        { start: "03/2010", end: "06/2012" },
      ],
      NOW,
    ),
  ).toBeCloseTo(16.0, 0);
});

test("overlapping jobs count once; gaps are not counted", () => {
  // 2019-10..2024-12 and 2024-01..2026-03 overlap; a 2023 internship sits inside.
  expect(
    experienceFromJobs(
      [
        { start: "12/2024", end: "03/2026" },
        { start: "01/2024", end: "03/2026" },
        { start: "10/2019", end: "12/2024" },
        { start: "05/2023", end: "11/2023" },
      ],
      NOW,
    ),
  ).toBeCloseTo(6.5, 0);
  // Two one-year jobs with a five-year gap: two years.
  expect(
    experienceFromJobs(
      [
        { start: "01/2010", end: "12/2010" },
        { start: "01/2016", end: "12/2016" },
      ],
      NOW,
    ),
  ).toBeCloseTo(2, 0);
});

test("an open end runs to today; no usable dates gives null", () => {
  expect(experienceFromJobs([{ start: "06/2024", end: null }], NOW)).toBeCloseTo(2.5, 0);
  expect(experienceFromJobs([{ start: null, end: "2020" }, { start: "?" }], NOW)).toBeNull();
  expect(experienceFromJobs([], NOW)).toBeNull();
});
