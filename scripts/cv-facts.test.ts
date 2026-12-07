/** Facts computed from a CV (migration 0125): dates, degrees, rules. No database. */
import { describe, expect, test } from "bun:test";

import {
  FACTS,
  degreeLevel,
  factRule,
  meetsRule,
  mergedMonths,
  parseMonth,
} from "../src/server/candidates/cv-facts.server";

const now = new Date("2026-12-06");
const m = (y: number, mo: number) => y * 12 + mo;

describe("CV dates", () => {
  test("reads the forms CVs use", () => {
    expect(parseMonth("Mar 2023", now)).toBe(m(2023, 3));
    expect(parseMonth("10/2022", now)).toBe(m(2022, 10));
    expect(parseMonth("2019-05", now)).toBe(m(2019, 5));
    expect(parseMonth("APRIL 2022", now)).toBe(m(2022, 4));
    expect(parseMonth("März 2020", now)).toBe(m(2020, 3));
    expect(parseMonth("2021", now)).toBe(m(2021, 6));
    expect(parseMonth("present", now)).toBe(m(2026, 12));
    expect(parseMonth("bis heute", now)).toBe(m(2026, 12));
    expect(parseMonth("somewhere", now)).toBeNull();
  });
  test("overlapping roles count once", () => {
    expect(
      mergedMonths([
        [m(2020, 1), m(2020, 12)],
        [m(2020, 6), m(2021, 5)],
      ]),
    ).toBe(17);
    expect(
      mergedMonths([
        [m(2020, 1), m(2020, 1)],
        [m(2022, 1), m(2022, 1)],
      ]),
    ).toBe(2);
  });
});

describe("degrees", () => {
  test("highest level named", () => {
    expect(degreeLevel("B.Sc Electronics Engineering; MS Project Management")).toBe(2);
    expect(degreeLevel("Bachelor's Degree in Electrical Engineering")).toBe(1);
    expect(degreeLevel("PhD Physics, TU Munich")).toBe(3);
    expect(degreeLevel("Dipl.-Ing. Nachrichtentechnik")).toBe(2);
    expect(degreeLevel("Apprenticeship as wholesale merchant")).toBe(0);
  });
});

describe("requirement rules", () => {
  test("reads facts, leaves skills alone", () => {
    FACTS.kinds.add("degree");
    expect(factRule("10+ years of experience in Telecom/IT")).toEqual({ kind: "years", min: 10 });
    expect(factRule("5-10 years technical pre-sales experience")).toEqual({
      kind: "years",
      min: 5,
    });
    expect(factRule("Readiness to work in a 3-shifts operating model (24/7)")).toEqual({
      kind: "shift",
    });
    expect(factRule("BSc in Computer Science")).toEqual({ kind: "degree", level: 1 });
    expect(factRule("Master's degree preferred")).toEqual({ kind: "degree", level: 2 });
    // The level comes from the JD's structured CEFR code, never from the wording.
    expect(factRule("Fluent German and English", ["de", "en"])).toEqual({ kind: "language" });
    expect(factRule("German", ["de"], 5)).toEqual({ kind: "language", min: 5 });
    expect(factRule("Kubernetes")).toBeNull();
    FACTS.kinds.delete("degree");
    // Degree is stored but not checked by default (recall gate cost).
    expect(factRule("BSc in Computer Science")).toBeNull();
  });
  test("years in the field, every language named", () => {
    const facts = {
      years: new Map([
        ["tel", 11],
        ["total", 14],
      ]),
      degree: 1,
      shift: false,
    };
    const has = (id: string) => id === "de";
    expect(meetsRule({ kind: "years", min: 10 }, facts, ["tel"], has)).toBe(true);
    expect(meetsRule({ kind: "years", min: 12 }, facts, ["tel"], has)).toBe(false);
    expect(meetsRule({ kind: "years", min: 12 }, facts, [], has)).toBe(true);
    expect(meetsRule({ kind: "language" }, facts, [], has, ["de"])).toBe(true);
    expect(meetsRule({ kind: "language" }, facts, [], has, ["de", "en"])).toBe(false);
    expect(meetsRule({ kind: "shift" }, facts, [], has)).toBe(false);
  });
  test("language level: below the asked level fails; not stated is left to the review", () => {
    const has = (id: string) => id === "de";
    const base = { years: new Map(), degree: 0, shift: false };
    const b1 = { ...base, langLevel: new Map([["de", 3]]) };
    const c1 = { ...base, langLevel: new Map([["de", 5]]) };
    expect(meetsRule({ kind: "language", min: 5 }, c1, [], has, ["de"])).toBe(true);
    expect(meetsRule({ kind: "language", min: 5 }, b1, [], has, ["de"])).toBe(false);
    expect(meetsRule({ kind: "language", min: 5 }, base, [], has, ["de"])).toBe(true);
    expect(meetsRule({ kind: "language", min: 5 }, undefined, [], has, ["de"])).toBe(true);
  });
});
