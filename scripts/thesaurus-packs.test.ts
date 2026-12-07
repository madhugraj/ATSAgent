import { describe, expect, test } from "bun:test";

import { labelMatcher } from "../src/server/candidates/concept-index.server";
import { cefrRank } from "../src/lib/jd-requirements";
import { languageExcerpt } from "../src/server/candidates/language-levels.server";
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

describe("language levels (read by AI; code only compares codes)", () => {
  test("CEFR codes rank, anything else is no level", () => {
    expect(cefrRank("A1")).toBe(1);
    expect(cefrRank("c1")).toBe(5);
    expect(cefrRank("C2")).toBe(6);
    expect(cefrRank("fluent")).toBe(0);
    expect(cefrRank(null)).toBe(0);
  });

  test("the excerpt sent to the model is the lines naming a language (thesaurus labels)", () => {
    const names = labelMatcher([
      { concept_id: "de", text: "German", case_sensitive: false },
      { concept_id: "de", text: "Deutsch", case_sensitive: false },
      { concept_id: "en", text: "English", case_sensitive: false },
    ]);
    const cv =
      "Jane Doe\nRF engineer, 8 years\nSkills: LTE, VoLTE\nSprachen\nDeutsch verhandlungssicher\nEnglish working proficiency\nHobbies: chess";
    const ex = languageExcerpt(cv, names);
    expect(ex).toContain("Deutsch verhandlungssicher");
    expect(ex).toContain("English working proficiency");
    expect(ex).not.toContain("RF engineer");
    expect(languageExcerpt("Python, Java, Kubernetes", names)).toBe("");
  });
});
