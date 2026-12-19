/** Organisation glossary — pure rules (docs/org-glossary-plan.md). */
import { describe, expect, test } from "bun:test";

import { exactHit, normTerm, termHit } from "../src/lib/term-norm";
import { minePairs } from "../src/lib/thesaurus-pairs";

process.env["DATABASE_URL"] ??= "postgres://localhost/unused";
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");
const { usableLabel, foldLabels, isAbbreviation } =
  await import("../src/server/thesaurus/thesaurus.server");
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

describe("which labels the search uses", () => {
  test("blocked never; approved and evidence always; suggested only from a person or the platform", () => {
    expect(usableLabel({ trust: "blocked", source: "person" })).toBe(false);
    expect(usableLabel({ trust: "approved", source: "learned_miss" })).toBe(true);
    expect(usableLabel({ trust: "evidence", source: "cv_pair" })).toBe(true);
    expect(usableLabel({ trust: "suggested", source: "cv_pair" })).toBe(false);
    expect(usableLabel({ trust: "suggested", source: "learned_miss" })).toBe(false);
    expect(usableLabel({ trust: "suggested", source: "person" })).toBe(true);
  });
  test("abbreviations are kept as written; translations by language; blocks win", () => {
    const row = (text: string, o: Partial<{ cs: boolean; lang: string; trust: string }> = {}) => ({
      conceptId: "c",
      text,
      textNorm: normTerm(text),
      lang: o.lang ?? "en",
      type: o.cs ? "abbreviation" : "synonym",
      caseSensitive: !!o.cs,
      trust: o.trust ?? "evidence",
      source: "cv_pair",
    });
    const f = foldLabels([
      row("Radio Access Network"),
      row("RAN", { cs: true }),
      row("réseau d'accès radio", { lang: "fr" }),
      row("radio network", { trust: "blocked" }),
      row("radio network"),
    ]);
    expect(f.exact).toEqual(["RAN"]);
    expect(f.terms).toEqual(["radio access network"]);
    expect(f.byLang).toEqual({ fr: ["reseau d'acces radio"] });
  });
});

describe("abbreviations", () => {
  test("match as written, whole word only", () => {
    expect(exactHit("Led the RAN rollout", "RAN")).toBe(true);
    expect(exactHit("RAN/Core integration", "RAN")).toBe(true);
    expect(exactHit("I ran the team", "RAN")).toBe(false);
    expect(exactHit("GRAND", "RAN")).toBe(false);
  });
  test("shape", () => {
    for (const a of ["RAN", "O&M", "CCNA", "GA4", "FP&A"]) expect(isAbbreviation(a)).toBe(true);
    for (const a of ["ran", "Ran", "R", "Network", "MySQL", "GitHub", "PyTorch", "IoT"])
      expect(isAbbreviation(a)).toBe(false);
    for (const a of ["KPIs", "SLDs", "K8S"]) expect(isAbbreviation(a)).toBe(true);
  });
});

describe("pairs written in documents", () => {
  test("long form then abbreviation, and the other way round", () => {
    expect(minePairs("Led Radio Access Network (RAN) rollout")).toEqual([
      { abbr: "RAN", long: "Radio Access Network" },
    ]);
    expect(minePairs("RAN (Radio Access Network) swap")).toEqual([
      { abbr: "RAN", long: "Radio Access Network" },
    ]);
    expect(minePairs("Operations and Maintenance (O&M)")).toEqual([
      { abbr: "O&M", long: "Operations and Maintenance" },
    ]);
  });
  test("letters must be the words' initials", () => {
    expect(minePairs("worked in Frankfurt am Main (DE)")).toEqual([]);
    expect(minePairs("English Advanced level (C1)")).toEqual([]);
    expect(minePairs("ran the team (TL)")).toEqual([]);
  });
});

describe("matching with abbreviations", () => {
  const cv = (text: string) =>
    ({
      id: "c",
      text: normTerm(text),
      raw: text,
      claims: [],
      cvLanguage: "en",
      experienceYears: 0,
    }) as never;
  const prof = { title: "t", mustHave: ["RAN"], niceToHave: [], location: {}, sector: "" } as never;
  const exp = [
    { requirement: "RAN", kind: "must" as const, terms: ["radio access network"], exact: ["RAN"] },
  ];
  const w = pm.normaliseWeights();
  const score = (t: string) => pm.coarseScore(cv(t), prof, exp, w, []).requirementHits[0]!.score;
  test("RAN or the full name is a hit; the verb is not", () => {
    expect(score("5 years of RAN optimisation")).toBeGreaterThan(0);
    expect(score("radio access network planning")).toBeGreaterThan(0);
    expect(score("I ran the delivery team")).toBe(0);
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
    const { isSearchTerm } = await import("../src/server/thesaurus/thesaurus.server");
    for (const t of ["SDN", "RAN tender", "Telco cloud", "nómina", "IP/MPLS", "5G"])
      expect(isSearchTerm(t)).toBe(true);
  });
  test("titles, employers, durations and numbers are dropped", async () => {
    const { isSearchTerm } = await import("../src/server/thesaurus/thesaurus.server");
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

describe("talent search with abbreviations", () => {
  test("RAN counts as written; the verb does not", async () => {
    const { rankPool } = await import("../src/server/agents/talent-search.server");
    const person = (id: string, resumeText: string) => ({
      candidateId: id,
      name: id,
      experienceYears: 5,
      location: null,
      skills: [],
      resumeText,
      currentEmployer: null,
    });
    const out = rankPool(
      [
        person("a", "Led the RAN swap"),
        person("b", "I ran the team"),
        person("c", "radio access network planning"),
      ],
      [{ skill: "RAN", terms: ["radio access network"], exact: ["RAN"] }],
      { experienceMin: 0, experienceMax: 40, location: null },
    );
    expect(out.map((m) => m.candidateId).sort()).toEqual(["a", "c"]);
  });
});

describe("spellsAbbreviation", () => {
  test("initials spell the abbreviation", async () => {
    const { spellsAbbreviation } = await import("../src/lib/thesaurus-pairs");
    expect(spellsAbbreviation("Network Operations Center", "NOC")).toBe(true);
    expect(spellsAbbreviation("NOC Operations", "NOC")).toBe(false);
    expect(spellsAbbreviation("GitLab CI/CD", "CI/CD")).toBe(false);
  });
});

describe("recall gate", () => {
  const base = {
    searches: [{ term: "RAN", search: 113, matching: 115 }],
    pairs: [{ a: "JavaScript", b: "JS", overlap: 100 }],
    matching: { good: 545, found: 414, queue: 2293 },
    noise: 0,
  };
  test("passes when nothing dropped", async () => {
    const { compareRecall } = await import("../src/server/thesaurus/recall.server");
    expect(compareRecall(base, base)).toEqual([]);
    // CV merges move counts a little.
    expect(
      compareRecall(base, { ...base, searches: [{ term: "RAN", search: 112, matching: 114 }] }),
    ).toEqual([]);
  });
  test("fails on a search drop, a path gap, recall, cost and noise", async () => {
    const { compareRecall } = await import("../src/server/thesaurus/recall.server");
    const fail = compareRecall(base, {
      searches: [{ term: "RAN", search: 20, matching: 115 }],
      pairs: [{ a: "JavaScript", b: "JS", overlap: 7 }],
      matching: { good: 545, found: 377, queue: 2900 },
      noise: 3,
    });
    expect(fail.some((f) => f.includes("search finds 20"))).toBe(true);
    expect(fail.some((f) => f.includes("but matching"))).toBe(true);
    expect(fail.some((f) => f.includes("overlap 7%"))).toBe(true);
    expect(fail.some((f) => f.startsWith("matching recall"))).toBe(true);
    expect(fail.some((f) => f.startsWith("reviews per good CV"))).toBe(true);
    expect(fail.some((f) => f.includes("screened-out"))).toBe(true);
  });
});

describe("low-confidence check rules", () => {
  const web = (o: Partial<import("../src/server/thesaurus/verify.server").WebEvidence> = {}) => ({
    i: 0,
    standard: true,
    category: "skill" as const,
    otherMeanings: [] as string[],
    note: "",
    ...o,
  });
  const pool = { fullCvs: 2, abbrOnlyCvs: 0, similarity: null };
  const abbr = { type: "abbreviation", text: "PR" };
  test("promotes a confirmed abbreviation with no second meaning in the pool", async () => {
    const { decide } = await import("../src/server/thesaurus/verify.server");
    expect(decide(abbr, web(), pool, null).trust).toBe("evidence");
  });
  test("holds an abbreviation used alone with different skills", async () => {
    const { decide } = await import("../src/server/thesaurus/verify.server");
    const v = decide(
      abbr,
      web({ otherMeanings: ["Pull Request"] }),
      { fullCvs: 2, abbrOnlyCvs: 50, similarity: 0.05 },
      null,
    );
    expect(v.trust).toBe("suggested");
    // Same skills on both sides: same meaning.
    expect(
      decide(
        abbr,
        web({ otherMeanings: ["x"] }),
        { fullCvs: 9, abbrOnlyCvs: 50, similarity: 0.4 },
        null,
      ).trust,
    ).toBe("evidence");
  });
  test("blocks a generic term unless the organisation's job descriptions use it", async () => {
    const { decide } = await import("../src/server/thesaurus/verify.server");
    const generic = web({ category: "not_searchable" });
    expect(decide({ type: "preferred", text: "work orders" }, generic, pool, null).trust).toBe(
      "blocked",
    );
    expect(decide({ type: "preferred", text: "work orders" }, generic, pool, null, 2).trust).toBe(
      "suggested",
    );
  });
  test("keeps experience terms and holds when the AI review disagrees", async () => {
    const { decide } = await import("../src/server/thesaurus/verify.server");
    const full = { type: "preferred", text: "Shared Rural Network" };
    expect(decide(full, web({ category: "experience" }), pool, null).trust).toBe("evidence");
    expect(decide(full, web(), pool, { rated: 10, goodRate: 0.1, baseRate: 0.5 }).trust).toBe(
      "suggested",
    );
    expect(decide(full, null, pool, null).trust).toBe("suggested");
  });
  test("cosine of skill profiles", async () => {
    const { cosine } = await import("../src/server/thesaurus/verify.server");
    expect(cosine(new Map([["a", 1]]), new Map([["a", 3]]))).toBeCloseTo(1);
    expect(cosine(new Map([["a", 1]]), new Map([["b", 1]]))).toBe(0);
    expect(cosine(new Map(), new Map([["b", 1]]))).toBeNull();
  });
});

describe("label confidence", () => {
  const base = {
    trust: "evidence",
    source: "cv_pair",
    type: "abbreviation",
    evidence: 1,
    decided: false,
  };
  test("a person's decision is final", async () => {
    const { labelConfidence } = await import("../src/lib/thesaurus-confidence");
    expect(labelConfidence({ ...base, trust: "approved", decided: true }).score).toBe(100);
    expect(labelConfidence({ ...base, trust: "blocked" }).score).toBe(0);
  });
  test("evidence moves the score and every point has a reason", async () => {
    const { labelConfidence } = await import("../src/lib/thesaurus-confidence");
    const unchecked = labelConfidence(base);
    const confirmed = labelConfidence({
      ...base,
      signals: {
        web: { standard: true, category: "skill", otherMeanings: ["x"] },
        pool: { fullCvs: 5, abbrOnlyCvs: 40, similarity: 0.5 },
        jdMentions: 2,
      },
    });
    const ambiguous = labelConfidence({
      ...base,
      signals: {
        web: { standard: true, category: "skill", otherMeanings: ["Pull Request"] },
        pool: { fullCvs: 2, abbrOnlyCvs: 50, similarity: 0.05 },
      },
    });
    expect(confirmed.score).toBeGreaterThan(75);
    expect(ambiguous.score).toBeLessThan(confirmed.score);
    expect(unchecked.score).toBeLessThan(confirmed.score);
    for (const c of [unchecked, confirmed, ambiguous])
      expect(c.reasons.reduce((n, r) => n + r.points, 0)).toBe(c.score);
  });
});

describe("competencies", () => {
  test("a competency lands on the requirement's own concept, any case", async () => {
    const { pickConcept } = await import("../src/server/candidates/competencies.server");
    const vocab = new Map([["business-to-business sales", "c1"]]);
    expect(pickConcept("Business-to-Business Sales", vocab)).toEqual({ id: "c1" });
    expect(pickConcept("Channel Partnerships", vocab)).toEqual({ create: "Channel Partnerships" });
  });
});

describe("competencies count as partial must-have evidence", () => {
  const hit = (score: number, derived?: boolean) => ({
    requirement: "r",
    kind: "must" as const,
    score,
    evidence: [],
    ...(derived ? { derived: true } : {}),
  });
  const res = (hits: ReturnType<typeof hit>[]) =>
    ({ candidateId: "c", score: 0, factors: [], requirementHits: hits, knockouts: [] }) as never;
  test("a competency-only hit is half a hit", async () => {
    const { isLikelyMatch, DERIVED } =
      await import("../src/server/candidates/profile-match.server");
    expect(DERIVED.mustCredit).toBe(0.5);
    // 1 of 2 real hits clears the half bar.
    expect(isLikelyMatch(res([hit(1), hit(0)]))).toBe(true);
    // 1 competency-only hit of 2 does not.
    expect(isLikelyMatch(res([hit(0.6, true), hit(0)]))).toBe(false);
    // 1 real + 2 competency-only of 4 does (2 credits of 4).
    expect(isLikelyMatch(res([hit(1), hit(0.6, true), hit(0.6, true), hit(0)]))).toBe(true);
  });
});

describe("concept index terms", () => {
  test("one row per term, strongest kept, blanks dropped", async () => {
    const { dedupeTerms } = await import("../src/server/candidates/concept-index.server");
    const out = dedupeTerms([
      { termNorm: "vran", strength: "listed" as const },
      { termNorm: "vran", strength: "demonstrated" as const },
      { termNorm: "x", strength: "listed" as const },
    ]);
    expect(out).toEqual([{ termNorm: "vran", strength: "demonstrated" }]);
  });
});

describe("copilot answers are plain markdown", () => {
  test("<br> becomes a middle dot, simple tags drop", async () => {
    const { plainMarkdown } = await import("../src/server/copilot/copilot.server");
    expect(plainMarkdown("| 42.8 yrs<br>Swindon, UK | <b>RAN</b> |")).toBe(
      "| 42.8 yrs · Swindon, UK | RAN |",
    );
  });

  test("record links go only to pages a tool returned", async () => {
    const { groundLinks, collectRecordPages, plainMarkdown } =
      await import("../src/server/copilot/copilot.server");
    const a = "/candidates/afde120a-26f5-46a7-9d24-af75bf4c0d6f";
    const b = "/candidates/0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
    const r = "/requisitions/5f6e7d8c-9b0a-4c1d-8e2f-3a4b5c6d7e8f";
    const found = collectRecordPages({
      profiles: [{ name: "MGCV 1156", page: a }],
      best: [{ candidateId: "x", name: "Priya Raman", page: b }],
      requisitions: [{ code: "REQ-42", title: "Data engineer", page: r }],
    });
    // a name or CV number a tool returned opens that candidate
    expect(groundLinks("see [MGCV 1156](/candidates)", found)).toBe(`see [MGCV 1156](${a})`);
    expect(groundLinks("[**Priya Raman**](/candidates?q=Priya%20Raman)", found)).toBe(
      `[**Priya Raman**](${b})`,
    );
    expect(groundLinks("[1156](/candidates)", found)).toBe(`[1156](${a})`);
    expect(groundLinks("[REQ-42](/requisitions)", found)).toBe(`[REQ-42](${r})`);
    // a returned page stays; one no tool returned is re-pointed by its name
    expect(groundLinks(`[MGCV 1156](${a})`, found)).toBe(`[MGCV 1156](${a})`);
    expect(groundLinks(`[MGCV 1156](${b.replace("0b1c", "ffff")})`, found)).toBe(
      `[MGCV 1156](${a})`,
    );
    // nothing returned for it: the text stays, the link goes
    expect(groundLinks("[Abhinav](/candidates?q=Abhinav)", found)).toBe("Abhinav");
    expect(groundLinks(`[Someone](${b.replace("0b1c", "ffff")})`, found)).toBe("Someone");
    // a count or the list itself keeps the list page; other app pages are untouched
    expect(groundLinks("[12 CVs with RAN](/candidates?q=RAN)")).toBe(
      "[12 CVs with RAN](/candidates)",
    );
    expect(groundLinks("open [Talent pool](/candidates)")).toBe("open [Talent pool](/candidates)");
    expect(groundLinks("[Import CVs](/candidates/import)")).toBe(
      "[Import CVs](/candidates/import)",
    );
    expect(groundLinks("[Agent settings](/agents/settings)")).toBe(
      "[Agent settings](/agents/settings)",
    );
    // the same name on two records links to neither
    const twice = collectRecordPages([
      { name: "Arun K", page: a },
      { name: "Arun K", page: b },
    ]);
    expect(groundLinks("[Arun K](/candidates)", twice)).toBe("Arun K");
    expect(plainMarkdown("[MGCV 1156](/candidates)<br>x", found)).toBe(`[MGCV 1156](${a}) · x`);
  });
});
