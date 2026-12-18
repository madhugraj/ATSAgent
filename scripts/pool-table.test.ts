import { describe, expect, test } from "bun:test";

import type { Application, CandidateVerification, MatchScore } from "../src/lib/data";
import {
  buildPoolRows,
  filterPoolRows,
  gaps,
  poolColumnOptions,
  poolFiltersSchema,
  type PoolCandidate,
} from "../src/lib/pool-table";

const now = Date.now();
const iso = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString();

function cand(id: string, over: Partial<PoolCandidate> = {}): PoolCandidate {
  return {
    id,
    full_name: `Person ${id}`,
    email: `${id}@example.com`,
    phone: "123",
    location: "Chennai",
    skills: ["react"],
    experience_years: 4,
    education: "BE",
    current_employer: "Acme",
    resume_text: "cv",
    employment_history: null,
    employment_history_count: 2,
    source: "direct",
    owner_id: null,
    created_at: iso(30),
    last_synced_at: null,
    ...over,
  } as unknown as PoolCandidate;
}
const app = (id: string, candidate: string, stage: string, req = "r1") =>
  ({
    id,
    candidate_id: candidate,
    requisition_id: req,
    stage,
    last_activity_at: iso(1),
  }) as unknown as Application;

const f = (over: Record<string, unknown> = {}) => poolFiltersSchema.parse(over);

const rows = buildPoolRows({
  candidates: [
    cand("a"),
    cand("b", { experience_years: 12, current_employer: "", created_at: iso(2) }),
    cand("c", { owner_id: "u1", employment_history_count: 0 }),
    cand("d", { email: "a@example.com", full_name: "Person a" }),
  ],
  applications: [app("x1", "a", "applied"), app("x2", "a", "l2", "r2"), app("x3", "b", "rejected")],
  scores: [
    { application_id: "x1", overall_score: 55 },
    { application_id: "x2", overall_score: 81 },
  ] as MatchScore[],
  verifications: [
    { candidate_id: "b", authenticity_score: 40, red_flags: [], summary: null },
  ] as unknown as CandidateVerification[],
  roles: [{ id: "r2", title: "Java Engineer", code: "R-2" }],
});
const ids = (filters = f(), userId = "u1") =>
  filterPoolRows(rows, filters, { userId }).map((r) => r.candidate.id);

describe("pool table", () => {
  test("primary is the most advanced application; score is the best", () => {
    const a = rows.find((r) => r.candidate.id === "a")!;
    expect(a.primary?.id).toBe("x2");
    expect(a.score).toBe(81);
    // The pool is not role-specific: the best match score names its role.
    expect(a.scoreRole).toBe("Java Engineer (R-2)");
    expect(rows.find((r) => r.candidate.id === "c")!.scoreRole).toBeNull();
  });

  test("work history counts from the slim list, not the missing array", () => {
    expect(gaps(cand("a"))).not.toContain("work history");
    expect(gaps(cand("c", { employment_history_count: 0 }))).toContain("work history");
  });

  test("views and filters", () => {
    expect(ids()).toEqual(["a", "b", "c", "d"]);
    expect(ids(f({ view: "interview" }))).toEqual(["a"]);
    expect(ids(f({ view: "closed" }))).toEqual(["b"]);
    expect(ids(f({ view: "unpooled" }))).toEqual(["c", "d"]);
    expect(ids(f({ view: "new" }))).toEqual(["b"]);
    expect(ids(f({ view: "flagged" }))).toEqual(["b"]);
    expect(ids(f({ view: "incomplete" }))).toEqual(["b", "c"]);
    expect(ids(f({ owner: "mine" }))).toEqual(["c"]);
    expect(ids(f({ requisitionId: "r2" }))).toEqual(["a"]);
    expect(ids(f({ minScore: 80 }))).toEqual(["a"]);
    expect(ids(f({ expBand: "10-14" }))).toEqual(["b"]);
    expect(ids(f({ fEmployer: ["Unknown"] }))).toEqual(["b"]);
    expect(ids(f({ q: "REACT" }))).toEqual(["a", "b", "c", "d"]);
    expect(ids(f({ q: "person b" }))).toEqual(["b"]);
  });

  test("duplicates are detected across the whole pool", () => {
    expect(ids(f({ view: "duplicates" }))).toEqual(["a", "d"]);
    expect(rows.find((r) => r.candidate.id === "a")!.dup?.count).toBe(2);
  });

  test("column options come from the whole pool", () => {
    const o = poolColumnOptions(rows);
    expect(o.employers).toEqual(["Acme", "Unknown"]);
    expect(o.rawSources).toEqual(["direct"]);
  });
});

describe("exact name", () => {
  test("a CV number opens that candidate, not every name it prefixes", () => {
    const mk = (id: string, full_name: string) =>
      ({ candidate: { id, full_name, skills: [] } }) as unknown as ReturnType<
        typeof buildPoolRows
      >[number];
    const rs = [mk("a", "MGCV 103"), mk("b", "MGCV 1030"), mk("c", "MGCV 1031")];
    const got = (q: string) =>
      filterPoolRows(rs, { ...f(), q }, { userId: "u1" }).map((r) => r.candidate.id);
    expect(got("MGCV 103")).toEqual(["a"]);
    expect(got("mgcv103")).toEqual(["a"]);
    expect(got("MGCV 10")).toEqual(["a", "b", "c"]);
  });
});
