import { expect, test } from "bun:test";
import { filterPoolRows } from "../src/lib/pool-table";
const row = (id: string, full_name: string, skills: string[] = []) =>
  ({
    candidate: {
      id,
      full_name,
      email: null,
      phone: null,
      current_employer: "Orange",
      education: null,
      location: null,
      skills,
      source: "upload",
      owner_id: null,
      experience_years: 3,
    },
    apps: [],
    primary: null,
    score: null,
  }) as never;
const f = {
  q: "RAN",
  source: "all",
  owner: "all",
  requisitionId: "all",
  fSource: [],
  fEmployer: [],
  fExp: [],
  fStage: [],
  minScore: 0,
  expBand: "all",
} as never;
test("glossary term: thesaurus hits and whole-word names only", () => {
  const out = filterPoolRows([row("a", "Frank Mills"), row("b", "Asha K"), row("c", "Ran Li")], f, {
    userId: "u",
    textIds: new Set(["b"]),
  });
  expect(out.map((r) => (r as { candidate: { id: string } }).candidate.id).sort()).toEqual([
    "b",
    "c",
  ]);
});
