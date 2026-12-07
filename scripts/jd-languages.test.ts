import { describe, expect, mock, test } from "bun:test";

// The thesaurus places a language name on its concept; no text patterns.
const actual = await import("../src/server/thesaurus/thesaurus.server");
mock.module("../src/server/thesaurus/thesaurus.server", () => ({
  ...actual,
  resolveText: async (_org: string, name: string) =>
    ({ German: { concepts: ["de"] }, French: { concepts: ["fr"] }, Dutch: { concepts: ["nl"] } })[
      name
    ] ?? null,
}));

const { withJdLanguages } = await import("../src/server/candidates/profile-match.server");

describe("JD languages reach matching by concept", () => {
  const base = [
    { requirement: "5G RAN", kind: "must" as const, terms: ["ran"] },
    { requirement: "Fluent German", kind: "must" as const, terms: [], languages: ["de"] },
  ];
  test("level on the requirement naming it; unnamed languages added as must-haves", async () => {
    const out = await withJdLanguages(
      "org",
      {
        languages: [
          { name: "German", level: "C1" },
          { name: "French", level: "B1" },
          { name: "Dutch", level: null },
          { name: "Klingon", level: "C2" },
        ],
      },
      base,
    );
    expect(out[1]).toMatchObject({ requirement: "Fluent German", languageMin: 5 });
    expect(out.slice(2)).toEqual([
      { requirement: "French (B1)", kind: "must", terms: [], languages: ["fr"], languageMin: 3 },
      { requirement: "Dutch", kind: "must", terms: [], languages: ["nl"] },
    ]);
    expect(base[1]).not.toHaveProperty("languageMin");
  });
  test("no languages, unchanged", async () => {
    expect(await withJdLanguages("org", { languages: [] }, base)).toBe(base);
  });
});
