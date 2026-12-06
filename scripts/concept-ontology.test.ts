/** Families by meaning (src/server/ontology/concept-ontology.server.ts). */
import { describe, expect, test } from "bun:test";

import { groupByMeaning } from "../src/server/ontology/concept-ontology.server";

const vec = (...xs: number[]) => {
  const v = Float32Array.from(xs);
  const n = Math.hypot(...xs);
  return v.map((x) => x / n);
};

describe("groupByMeaning", () => {
  const used = [
    { id: "a", label: "Telecommunications", kind: "domain", demand: 2, supply: 100 },
    { id: "b", label: "Radio Access Network", kind: "skill", demand: 0, supply: 90 },
    { id: "c", label: "5G", kind: "skill", demand: 0, supply: 80 },
    { id: "d", label: "Sales", kind: "domain", demand: 1, supply: 120 },
    { id: "e", label: "Account Management", kind: "skill", demand: 1, supply: 70 },
    { id: "f", label: "English", kind: "language", demand: 3, supply: 500 },
    { id: "g", label: "No vector", kind: "skill", demand: 1, supply: 0 },
  ];
  const vectors = new Map([
    ["a", vec(1, 0.1, 0)],
    ["b", vec(0.9, 0.2, 0)],
    ["c", vec(0.95, 0, 0.1)],
    ["d", vec(0, 1, 0.1)],
    ["e", vec(0.1, 0.9, 0)],
    ["f", vec(0, 0, 1)],
  ]);
  const g = groupByMeaning(used, vectors);

  test("close meanings share a family named by its domain", () => {
    expect(g.of.get("b")).toBe("Telecommunications");
    expect(g.of.get("c")).toBe("Telecommunications");
    expect(g.of.get("e")).toBe("Sales");
  });

  test("languages are their own family; no vector means Other", () => {
    expect(g.of.get("f")).toBe("Languages");
    expect(g.of.has("g")).toBe(false);
    expect(g.names).toContain("Other");
  });

  test("the same data gives the same families", () => {
    expect(groupByMeaning(used, vectors).names).toEqual(g.names);
  });
});
