import { describe, expect, test } from "bun:test";

import { languageLevels } from "../src/server/candidates/cv-facts.server";
import { labelMatcher } from "../src/server/candidates/concept-index.server";
import { readLevel, requiredLevel } from "../src/lib/language-level";
import { normTerm } from "../src/lib/term-norm";
import { PACKS, sharedAbbreviations } from "../src/lib/thesaurus-packs";

/** Words that would match ordinary prose if used as case-insensitive labels. */
const COMMON = new Set([
  "can",
  "node",
  "go",
  "agile",
  "scrum",
  "interim",
  "business",
  "net",
  "rest",
  "data",
]);

describe("platform starter packs", () => {
  const all = PACKS.flatMap((p) => p.concepts.map((c) => ({ ...c, sector: p.sector })));

  test("every label is unique per concept and fits the label limit", () => {
    const seen = new Set<string>();
    for (const c of all) {
      const k = c.label.toLowerCase();
      expect(seen.has(k)).toBe(false);
      seen.add(k);
      for (const t of [c.label, ...(c.syn ?? []), ...(c.abbr ?? [])])
        expect(t.length).toBeLessThanOrEqual(80);
    }
  });

  test("short or common words are abbreviations (case-sensitive), never synonyms", () => {
    for (const c of all)
      for (const s of c.syn ?? []) {
        expect(COMMON.has(normTerm(s))).toBe(false);
        if (/^[\x20-\x7e]+$/.test(s)) expect(s.length).toBeGreaterThanOrEqual(3);
      }
  });

  test("the Manning examples are covered", () => {
    const abbrs = new Set(all.flatMap((c) => c.abbr ?? []));
    for (const a of [
      "K8s",
      "CI/CD",
      "O-RAN",
      "VoLTE",
      "OSS",
      "BSS",
      "RAG",
      "GenAI",
      "IaC",
      "SIEM",
      "SAST",
      "DAST",
      "ADAS",
      "ECU",
      "PMIC",
      "NPI",
      "ATE",
      "FICO",
      "BDD",
      "UAT",
      "ITIL",
      "PMP",
      "SLA",
    ])
      expect(abbrs.has(a)).toBe(true);
    const labels = new Set(all.map((c) => c.label));
    for (const l of [
      "EU Blue Card",
      "Work permit",
      "Visa sponsorship",
      "Hybrid work",
      "Candidate sourcing",
      "Candidate screening",
      "Shortlisting",
      "Candidate submission",
      "Onboarding",
    ])
      expect(labels.has(l)).toBe(true);
  });

  test("an abbreviation with two senses is known (SOC)", () => {
    expect(sharedAbbreviations().get("soc")?.sort()).toEqual([
      "Security Operations Centre",
      "System on Chip",
    ]);
  });
});

describe("CEFR level", () => {
  test("codes, ranges and words", () => {
    expect(readLevel("German C1")).toBe(5);
    expect(readLevel("English (B2/C1)")).toBe(5);
    expect(readLevel("French - A2")).toBe(2);
    expect(readLevel("Spanish: native speaker")).toBe(6);
    expect(readLevel("Deutsch verhandlungssicher")).toBe(5);
    expect(readLevel("English – business proficient")).toBe(4);
    expect(readLevel("upper-intermediate Italian")).toBe(4);
    expect(readLevel("Dutch basic")).toBe(2);
    expect(readLevel("German")).toBeNull();
    expect(requiredLevel("Fluent German (min. C1)")).toBe(5);
  });

  test("each language on a line keeps its own level", () => {
    const match = labelMatcher([
      { concept_id: "de", text: "German", case_sensitive: false },
      { concept_id: "en", text: "English", case_sensitive: false },
      { concept_id: "fr", text: "French", case_sensitive: false },
    ]);
    const got = languageLevels("Languages\nGerman C1, English native\nFrench (basic)", match);
    expect(got.get("de")?.level).toBe(5);
    expect(got.get("en")?.level).toBe(6);
    expect(got.get("fr")?.level).toBe(2);
    expect(languageLevels("I speak German.", match).size).toBe(0);
  });
});

import { withLanguageLines } from "../src/lib/jd-requirements";

describe("JD language levels become requirement lines", () => {
  const base = { mustHave: ["5G RAN", "German"], niceToHave: ["Fluent English"] } as never;
  test("level added, stated level kept, missing language added", () => {
    const out = withLanguageLines({
      ...(base as object),
      languages: [
        { name: "German", level: "C1" },
        { name: "English", level: "B2" },
        { name: "French", level: "B1" },
        { name: "Dutch", level: null },
      ],
    } as never);
    expect(out.mustHave).toEqual(["5G RAN", "German (C1)", "French (B1)", "Dutch"]);
    expect(out.niceToHave).toEqual(["Fluent English"]);
  });
  test("no languages, unchanged", () => {
    const r = { ...(base as object), languages: [] } as never;
    expect(withLanguageLines(r)).toBe(r);
  });
});
