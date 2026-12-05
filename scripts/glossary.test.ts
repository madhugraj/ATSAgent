/** Organisation glossary — pure rules (docs/org-glossary-plan.md). */
import { describe, expect, test } from "bun:test";

import { normTerm, termHit } from "../src/lib/term-norm";

process.env["DATABASE_URL"] ??= "postgres://localhost/unused";
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");
const { usable } = await import("../src/server/glossary/glossary.server");
const pm = await import("../src/server/candidates/profile-match.server");

describe("normalising terms", () => {
  test("lower-case, accents folded, spaces collapsed", () => {
    expect(normTerm("  Réseau   d'Accès  RADIO ")).toBe("reseau d'acces radio");
    expect(normTerm("Ingénieur Télécom")).toBe("ingenieur telecom");
  });
});

describe("term matching", () => {
  test("a short term stands alone in any script", () => {
    expect(termHit("senior ran engineer", "ran")).toBe(true);
    expect(termHit("grand total", "ran")).toBe(false);
    expect(termHit("ingeniero (ran) movil", "ran")).toBe(true);
    expect(termHit("trançado", "ran")).toBe(false);
  });
  test("accent-folded hay matches an accent-free term and the reverse", () => {
    expect(
      termHit(normTerm("Ingénieur réseau d'accès radio"), normTerm("reseau d'acces radio")),
    ).toBe(true);
    expect(termHit(normTerm("Funkzugangsnetz Planung"), normTerm("Funkzugangsnetz"))).toBe(true);
  });
});

describe("which forms the search uses", () => {
  test("blocked never; approved always; suggested only from the role's expansion or a person", () => {
    expect(usable({ status: "blocked", source: "person" })).toBe(false);
    expect(usable({ status: "approved", source: "learned_miss" })).toBe(true);
    expect(usable({ status: "suggested", source: "ai_expansion" })).toBe(true);
    expect(usable({ status: "suggested", source: "learned_miss" })).toBe(false);
  });
});

describe("other-language safety net", () => {
  const hit = (score: number, sector = 0.1) =>
    ({
      candidateId: "x",
      score,
      factors: [{ key: "sector", score: sector, weight: 0.1, evidence: [] }],
      requirementHits: [{ requirement: "r", kind: "must", score, evidence: [] }],
      knockouts: [],
    }) as never;
  test("the pool's main language is its most common", () => {
    expect(
      pm.homeLanguage([{ cvLanguage: "de" }, { cvLanguage: "en" }, { cvLanguage: "de" }]),
    ).toBe("de");
    expect(pm.homeLanguage([])).toBe("en");
  });
  const musts = (scores: number[], sector = 0.1) =>
    ({
      candidateId: "x",
      score: 0,
      factors: [{ key: "sector", score: sector, weight: 0.1, evidence: [] }],
      requirementHits: scores.map((score, i) => ({
        requirement: `r${i}`,
        kind: "must",
        score,
        evidence: [],
      })),
      knockouts: [],
    }) as never;
  test("reviewed when another language and half the must-haves, or sector plus one", () => {
    expect(pm.otherLanguageSignal({ cvLanguage: "es" }, hit(0.35), "en")).toBe(true);
    expect(pm.otherLanguageSignal({ cvLanguage: "es" }, hit(0, 1), "en")).toBe(false);
    expect(pm.otherLanguageSignal({ cvLanguage: "es" }, musts([0.5, 0, 0, 0]), "en")).toBe(false);
    expect(pm.otherLanguageSignal({ cvLanguage: "es" }, musts([0.5, 0.5, 0, 0]), "en")).toBe(true);
    expect(pm.otherLanguageSignal({ cvLanguage: "es" }, musts([0.5, 0, 0, 0], 0.9), "en")).toBe(
      true,
    );
    expect(pm.otherLanguageSignal({ cvLanguage: "es" }, hit(0), "en")).toBe(false);
    expect(pm.otherLanguageSignal({ cvLanguage: "en" }, hit(1), "en")).toBe(false);
    expect(pm.otherLanguageSignal({ cvLanguage: null }, hit(1), "en")).toBe(false);
  });
});

describe("translations stay with their language", () => {
  const cv = (lang: string | null, text: string) =>
    ({ id: "c", text, claims: [], cvLanguage: lang, experienceYears: 0 }) as never;
  const exp = [
    {
      requirement: "Payroll",
      kind: "must" as const,
      terms: ["payroll"],
      byLang: { es: ["nomina"] },
    },
  ];
  const prof = {
    title: "t",
    mustHave: ["Payroll"],
    niceToHave: [],
    location: {},
    sector: "",
  } as never;
  const w = pm.normaliseWeights();
  test("a Spanish term counts only in a Spanish CV", () => {
    const es = pm.coarseScore(cv("es", "gestion de nomina"), prof, exp, w, []);
    const en = pm.coarseScore(cv("en", "gestion de nomina"), prof, exp, w, []);
    expect(es.requirementHits[0]!.score).toBeGreaterThan(0);
    expect(en.requirementHits[0]!.score).toBe(0);
  });
});

describe("learned phrases", () => {
  test("skills and abbreviations are kept", async () => {
    const { isSearchTerm } = await import("../src/server/glossary/glossary.server");
    for (const t of ["SDN", "RAN tender", "Telco cloud", "nómina", "IP/MPLS", "5G"])
      expect(isSearchTerm(t)).toBe(true);
  });
  test("titles, employers, durations and numbers are dropped", async () => {
    const { isSearchTerm } = await import("../src/server/glossary/glossary.server");
    for (const t of [
      "Co-founder & COO",
      "Network Engineer",
      "Bouygues Telecom",
      "Türk Telekom",
      "Liberty Global",
      "10 years 3 months",
      "2015",
      "Senior Core Infrastructure Design Consultant",
    ])
      expect(isSearchTerm(t)).toBe(false);
  });
});
