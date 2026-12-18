import { expect, test } from "bun:test";

import { filterPoolRows, hasWords, rankPoolRows, wordsOf } from "../src/lib/pool-table";
import {
  evaluateSearch,
  hasNot,
  isBooleanQuery,
  parseSearchQuery,
  searchTerms,
} from "../src/lib/search-query";

test("plain phrases are not boolean", () => {
  expect(isBooleanQuery("team lead")).toBe(false);
  expect(isBooleanQuery("Research and Development")).toBe(false);
  expect(isBooleanQuery('"R AND D"')).toBe(false);
  expect(isBooleanQuery("Java AND Kafka")).toBe(true);
  expect(isBooleanQuery("(Java)")).toBe(true);
});

test("AND binds tighter than OR; adjacent words are one phrase", () => {
  expect(parseSearchQuery("Spring Boot AND Kafka OR team lead")).toEqual({
    kind: "or",
    nodes: [
      {
        kind: "and",
        nodes: [
          { kind: "term", text: "Spring Boot" },
          { kind: "term", text: "Kafka" },
        ],
      },
      { kind: "term", text: "team lead" },
    ],
  });
});

test("brackets, NOT and quotes", () => {
  const t = parseSearchQuery('Java AND (Kafka OR "Rabbit MQ") NOT intern')!;
  expect(t).toEqual({
    kind: "and",
    nodes: [
      { kind: "term", text: "Java" },
      {
        kind: "or",
        nodes: [
          { kind: "term", text: "Kafka" },
          { kind: "term", text: "Rabbit MQ" },
        ],
      },
      { kind: "not", node: { kind: "term", text: "intern" } },
    ],
  });
  expect(searchTerms(t)).toEqual(["Java", "Kafka", "Rabbit MQ", "intern"]);
});

test("broken queries never throw", () => {
  expect(parseSearchQuery("AND OR")).toBeNull();
  expect(parseSearchQuery("((Java")).toEqual({ kind: "term", text: "Java" });
  expect(parseSearchQuery("Java )) OR")).toEqual({ kind: "term", text: "Java" });
  expect(parseSearchQuery("NOT")).toBeNull();
});

test("words are split without patterns", () => {
  expect(wordsOf("Jean-Luc O'Neil, MGCV 103")).toEqual(["jean", "luc", "o", "neil", "mgcv", "103"]);
  expect(wordsOf("Málaga · Düsseldorf")).toEqual(["málaga", "düsseldorf"]);
  expect(hasWords("Frank Mills", ["ran"])).toBe(false);
  expect(hasWords("Ran Li", ["ran"])).toBe(true);
  expect(hasWords("Banco de España", ["de", "españa"])).toBe(true);
});

const row = (id: string, full_name: string, skills: string[] = []) =>
  ({
    candidate: {
      id,
      full_name,
      email: null,
      phone: null,
      current_employer: null,
      education: null,
      location: "Madrid",
      skills,
      source: "upload",
      owner_id: null,
      experience_years: 3,
    },
    apps: [],
    primary: null,
    score: null,
  }) as never;
const f = (q: string) =>
  ({
    q,
    source: "all",
    owner: "all",
    requisitionId: "all",
    fSource: [],
    fEmployer: [],
    fExp: [],
    fStage: [],
    minScore: 0,
    expBand: "all",
  }) as never;
const ids = (out: unknown[]) =>
  out.map((r) => (r as { candidate: { id: string } }).candidate.id).sort();
const rows = [row("a", "Ana Ruiz"), row("b", "Ben Cole", ["Kafka"]), row("c", "Tamara Li")];

test("boolean mode: the server's set is the answer", () => {
  const out = filterPoolRows(rows, f("Java AND Kafka"), {
    userId: "u",
    textIds: new Set(["b"]),
    textMode: "boolean",
  });
  expect(ids(out)).toEqual(["b"]);
});

test("semantic mode: meaning hits join whole-word field hits", () => {
  const out = filterPoolRows(rows, f("network operations centre"), {
    userId: "u",
    textIds: new Set(["a", "c"]),
    textMode: "semantic",
  });
  expect(ids(out)).toEqual(["a", "c"]);
  // Location matches as a whole word alongside meaning hits.
  expect(ids(filterPoolRows(rows, f("madrid"), { userId: "u", textIds: new Set(["b"]) }))).toEqual([
    "a",
    "b",
    "c",
  ]);
});

test("nothing found by meaning: partial names still work", () => {
  const out = filterPoolRows(rows, f("tam"), {
    userId: "u",
    textIds: new Set(),
    textMode: "semantic",
  });
  expect(ids(out)).toEqual(["c"]);
});

test("boolean mode with no hits finds nobody", () => {
  const out = filterPoolRows(rows, f("Java AND Kafka"), {
    userId: "u",
    textIds: new Set(),
    textMode: "boolean",
  });
  expect(ids(out)).toEqual([]);
});

// Known candidates and the phrases their CVs answer (by thesaurus or meaning).
const HITS = new Map<string, Map<string, number>>([
  [
    "Java",
    new Map([
      ["alice", 1],
      ["bob", 1],
      ["dan", 0.9],
    ]),
  ],
  [
    "Spring",
    new Map([
      ["alice", 1],
      ["carol", 1],
      ["dan", 0.8],
      ["erin", 1],
    ]),
  ],
]);
const EVERYONE = ["alice", "bob", "carol", "dan", "erin", "frank"];
const run = (q: string) => evaluateSearch(parseSearchQuery(q)!, HITS, () => EVERYONE);

test('"Java AND Spring" keeps only people who answer both, relevance added', () => {
  const out = run("Java AND Spring");
  expect([...out.keys()].sort()).toEqual(["alice", "dan"]);
  expect(out.get("alice")).toBe(2);
  expect(out.get("dan")).toBeCloseTo(1.7);
});

test("OR ranks people answering more phrases higher; NOT subtracts from the pool", () => {
  const or = run("Java OR Spring");
  expect([...or.keys()].sort()).toEqual(["alice", "bob", "carol", "dan", "erin"]);
  expect(or.get("alice")!).toBeGreaterThan(or.get("bob")!);
  expect([...run("Spring NOT Java").keys()].sort()).toEqual(["carol", "erin"]);
  expect([...run("NOT Java").keys()].sort()).toEqual(["carol", "erin", "frank"]);
  expect(hasNot(parseSearchQuery("Java AND (Spring OR NOT Kafka)")!)).toBe(true);
  expect(hasNot(parseSearchQuery("Java AND Spring")!)).toBe(false);
});

test("every phrase of a long query is kept (no 12-phrase cap)", () => {
  const q = Array.from({ length: 20 }, (_, i) => `skill${i}`).join(" OR ");
  expect(searchTerms(parseSearchQuery(q)!)).toHaveLength(20);
});

test("search results are ranked by relevance, the exact name first", () => {
  const mk = (id: string, full_name: string) =>
    ({ candidate: { id, full_name }, apps: [], primary: null, score: null }) as never;
  const rows = [mk("a", "Asha K"), mk("b", "Ben Java"), mk("c", "Chen L"), mk("d", "Java")];
  const ranked = rankPoolRows(
    rows,
    "Java",
    new Map([
      ["a", 0.6],
      ["c", 0.95],
    ]),
  ) as {
    candidate: { id: string };
  }[];
  expect(ranked.map((r) => r.candidate.id)).toEqual(["d", "b", "c", "a"]);
  // No query: the pool's own order.
  expect(rankPoolRows(rows, "", undefined)).toEqual(rows);
});
