/**
 * Shortlist (plan rows 9–10, C2): every server function is capability-gated and
 * org-scoped; decisions need a recruiter-side role and are audited; a
 * shortlist decision adds the person to the role's pipeline like a pool match
 * (default stage, no message); the Candidate Identification template grants
 * the shortlist capability through its agents.
 *
 * Run: bun test scripts/shortlist.test.ts
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The RPC module and its server-only helpers (decisions, CSV) read as one.
const src =
  readFileSync("src/lib/shortlist.functions.ts", "utf8") +
  readFileSync("src/lib/shortlist.server.ts", "utf8");

describe("shortlist server functions", () => {
  test("every function is gated on matching.shortlist after requireOrg", () => {
    const fns = src.match(/createServerFn\(/g)?.length ?? 0;
    expect(fns).toBe(7);
    expect(
      src.match(/\.middleware\(\[requireOrg, requireCapability\("matching\.shortlist"\)\]\)/g)
        ?.length,
    ).toBe(fns);
  });
  test("every query is org-scoped and client requisition ids are checked", () => {
    expect(src.match(/assertRequisitionInOrg\(/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
    expect(src).toContain("eq(profileMatchScores.orgId, context.orgId)");
    expect(src).toContain("eq(candidates.orgId, context.orgId)");
  });
  test("decisions and re-ranks need a recruiter-side role; decisions are audited", () => {
    const decide = src.slice(
      src.indexOf("export const decideShortlistFn"),
      src.indexOf("export const rerankFn"),
    );
    expect(decide).toContain("assertRole(context.userId, context.orgId, RECRUITER_SIDE)");
    expect(decide).toContain("recordShortlistDecision(context, data)");
    const record = src.slice(
      src.indexOf("export async function recordShortlistDecision("),
      src.indexOf("export async function shortlistCsv("),
    );
    expect(record).toContain("writeAudit(");
    expect(record).toContain("captureFeedback(");
    const rerank = src.slice(
      src.indexOf("export const rerankFn"),
      src.indexOf("export const shortlistCsvFn"),
    );
    expect(rerank).toContain("assertRole(");
  });
  test("shortlisting adds the person like a pool match and never moves an existing application", () => {
    expect(src).not.toMatch(/insert\(applications\)[\s\S]{0,400}?\bstage\s*:/);
    expect(src).toContain(".onConflictDoNothing()");
    expect(src).not.toMatch(/update\(applications\)/);
  });
  test("CSV cells are escaped against formula injection", () => {
    expect(src).toContain(`.replace(/^[=+\\-@]/, "'$&")`);
  });
});

describe("one shortlist, on screen and in the CSV (Phase 2)", () => {
  const csv =
    src.slice(
      src.indexOf("export const shortlistCsvFn"),
      src.indexOf("export const evaluateShortlistFn"),
    ) + src.slice(src.indexOf("export async function shortlistCsv("));
  test("the CSV reads the page's rows through loadShortlist, with the page's view", () => {
    expect(csv).toContain("ShortlistView.parse(d)");
    expect(csv).toContain("await loadShortlist(");
    expect(csv).toContain("data.filter");
    expect(csv).toContain("data.minScore");
    // No second query of its own that could pick other rows or another order.
    expect(csv.slice(0, csv.indexOf("const esc"))).not.toContain(".from(profileMatchScores)");
    expect(csv).toContain("r.rank,");
  });
  test("the page sends its tab, score floor and length with the CSV request", () => {
    const page = readFileSync("src/routes/shortlists.$requisitionId.tsx", "utf8");
    const exp = page.slice(page.indexOf("async function exportCsv"));
    expect(exp.slice(0, 400)).toContain("filter,");
    expect(exp.slice(0, 400)).toContain("view(floor)");
    // Every floor, Everyone included, asks for the same length (NEW-R12).
    expect(page).toContain("limit: SHORTLIST_LIMIT,");
    expect(page).not.toContain("limit: 150");
  });
});

describe("Hold, wording and phone layout (TC-37, NEW-R19, NEW-R20)", () => {
  const page = readFileSync("src/routes/shortlists.$requisitionId.tsx", "utf8");
  test("cards offer Hold with a reason and say shortlisting sends nothing", () => {
    expect(page).toContain("Hold");
    expect(page).toContain("On hold · {row.decisionNote} · Undo");
    expect(page).toContain('["held", "On hold"]');
    expect(page).toContain("Nothing is sent to the candidate.");
  });
  test("the hold reason is checked on the server, with the same role check", () => {
    const decide = src.slice(src.indexOf("export const decideShortlistFn"));
    expect(decide).toContain("holdReasonRefusal(data.decision, data.note)");
  });
  test("the filter row and header actions wrap on a phone", () => {
    expect(page).toContain('<div className="flex flex-wrap gap-2">');
    expect(page).toContain('<div className="flex flex-wrap items-center gap-1">');
    expect(page).not.toContain('<div className="flex gap-1">');
  });
});

describe("re-rank only approved requisitions (Phase 2)", () => {
  test("the server refuses the rest with a reason", () => {
    const rerank = src.slice(
      src.indexOf("export const rerankFn"),
      src.indexOf("export const shortlistCsvFn"),
    );
    expect(rerank).toContain("rerankRefusal(req?.status)");
    expect(rerank.indexOf("throw new Error(refusal)")).toBeLessThan(
      rerank.indexOf("requestRequisitionMatch(context.orgId"),
    );
  });
  test("refusals say why and what happens next", async () => {
    const { rerankRefusal, notRankedLabel, isRankable } = await import("../src/lib/shortlist");
    expect(rerankRefusal("approved")).toBeNull();
    expect(isRankable("approved")).toBe(true);
    expect(rerankRefusal("draft")).toBe(
      "Only approved requisitions are ranked. This one is a draft, so it is not ranked yet; it is ranked once it is approved.",
    );
    expect(rerankRefusal("pending_hr")).toContain("waiting for the HR head's approval");
    expect(rerankRefusal("closed")).toBe(
      "Only approved requisitions are ranked, and this one is closed.",
    );
    expect(rerankRefusal(undefined)).toContain("not approved");
    expect(notRankedLabel("draft")).toBe("not ranked yet · ranked once approved");
    expect(notRankedLabel("approved")).toBe("not ranked yet");
  });
  test("the Shortlists list includes drafts and roles waiting for approval", () => {
    const list = src.slice(
      src.indexOf("export const listRankedRequisitionsFn"),
      src.indexOf("export type ShortlistRow"),
    );
    expect(list).toContain(".leftJoin(");
    expect(list).toContain('"draft"');
    expect(list).toContain("ranked:");
    const page = readFileSync("src/routes/shortlists.index.tsx", "utf8");
    expect(page).toContain("notRankedLabel(r.status)");
  });
});

describe("Candidate Identification template", () => {
  test("its agents resolve the shortlist and pool capabilities", async () => {
    const { WORKFLOW_TEMPLATES } = await import("../src/lib/workflow-templates");
    const { AGENT_CAPABILITIES } = await import("../src/lib/capabilities");
    const t = WORKFLOW_TEMPLATES.find((x) => x.id === "candidate-identification")!;
    const caps = new Set(
      t.graph.nodes
        .filter((n) => n.kind === "agent")
        .flatMap((n) => AGENT_CAPABILITIES[String(n.data.agentType)] ?? []),
    );
    expect(caps.has("matching.shortlist")).toBe(true);
    expect(caps.has("matching.pool")).toBe(true);
    expect(caps.has("pipeline.requisitions")).toBe(true);
    expect(caps.has("recruiting.interviews")).toBe(false);
    expect(caps.has("recruiting.offers")).toBe(false);
    expect(caps.has("recruiting.voice")).toBe(false);
  });
});

describe("evaluation", () => {
  test("precision and recall at k, and each person's rank", async () => {
    const { evaluateRanking } = await import("../src/lib/shortlist-eval");
    const ranked = Array.from({ length: 30 }, (_, i) => ({
      name: `P ${i + 1}`,
      email: `p${i + 1}@x.test`,
    }));
    const r = evaluateRanking(ranked, ["p1@x.test", "P 7", "p25@x.test", "nobody@x.test"]);
    expect(r.found).toBe(3);
    expect(r.positions.map((p) => p.rank)).toEqual([1, 7, 25, null]);
    expect(r.atK.find((x) => x.k === 5)).toEqual({ k: 5, precision: 0.2, recall: 0.25 });
    expect(r.atK.find((x) => x.k === 10)!.recall).toBe(0.5);
  });
});
