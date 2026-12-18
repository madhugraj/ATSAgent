/**
 * TC-1 / TC-42: the requisitions list searches by code and title, filters by
 * status and department together with the search, sorts and pages.
 *
 * Run: bun test scripts/requisition-list.test.ts
 */
import { describe, expect, test } from "bun:test";

import { listRequisitionPage } from "../src/lib/requisition-list";

const rows = [
  {
    code: "REQ-1",
    title: "Backend Engineer",
    status: "approved",
    department_id: "eng",
    created_at: "2026-01-01",
  },
  {
    code: "REQ-2",
    title: "Account Manager",
    status: "draft",
    department_id: "sales",
    created_at: "2026-02-01",
  },
  {
    code: "REQ-3",
    title: "Frontend Engineer",
    status: "pending_hr",
    department_id: "eng",
    created_at: "2026-03-01",
  },
  {
    code: "REQ-23",
    title: "Data Analyst",
    status: "approved",
    department_id: null,
    created_at: "2026-04-01",
  },
];
const base = { query: "", status: "all", department: "all", sort: "newest" as const, page: 1 };

describe("listRequisitionPage", () => {
  test("search matches code and title, case-insensitive", () => {
    expect(
      listRequisitionPage(rows, { ...base, query: "engineer" }).rows.map((r) => r.code),
    ).toEqual(["REQ-3", "REQ-1"]);
    const byCode = listRequisitionPage(rows, { ...base, query: "req-23" });
    expect(byCode.rows.map((r) => r.code)).toEqual(["REQ-23"]);
    expect(byCode.matched).toBe(1);
    expect(byCode.total).toBe(4);
  });

  test("status and department filters combine with the search", () => {
    const r = listRequisitionPage(rows, {
      ...base,
      query: "engineer",
      status: "approved",
      department: "eng",
    });
    expect(r.rows.map((x) => x.code)).toEqual(["REQ-1"]);
    expect(
      listRequisitionPage(rows, { ...base, department: "none" }).rows.map((x) => x.code),
    ).toEqual(["REQ-23"]);
  });

  test("sorts by oldest, title and status", () => {
    expect(listRequisitionPage(rows, { ...base, sort: "oldest" }).rows[0]!.code).toBe("REQ-1");
    expect(listRequisitionPage(rows, { ...base, sort: "title" }).rows.map((r) => r.code)).toEqual([
      "REQ-2",
      "REQ-1",
      "REQ-23",
      "REQ-3",
    ]);
    expect(listRequisitionPage(rows, { ...base, sort: "status" }).rows.map((r) => r.code)).toEqual([
      "REQ-2",
      "REQ-3",
      "REQ-23",
      "REQ-1",
    ]);
  });

  test("pages, clamping a page past the end", () => {
    const p2 = listRequisitionPage(rows, { ...base, perPage: 3, page: 2 });
    expect(p2.rows.map((r) => r.code)).toEqual(["REQ-1"]);
    expect(p2.pages).toBe(2);
    expect(listRequisitionPage(rows, { ...base, perPage: 3, page: 9 }).page).toBe(2);
    expect(listRequisitionPage([], base)).toMatchObject({
      rows: [],
      pages: 1,
      page: 1,
      matched: 0,
    });
  });
});
