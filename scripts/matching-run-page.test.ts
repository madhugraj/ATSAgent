/**
 * Matching page wiring for robust bulk scoring and the pool list (recruiter
 * tests TC-3, TC-8, TC-14, TC-16, TC-17, TC-35, TC-44; NEW-R8/9/10/15/21).
 * Static checks in the style of scripts/matching-counters.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";

const page = readFileSync("src/routes/matching.tsx", "utf8");
const fns = readFileSync("src/lib/matching.functions.ts", "utf8");
const reqPage = readFileSync("src/routes/requisitions.$id.tsx", "utf8");

describe("bulk scoring is saved by the server and sent in chunks", () => {
  test("the page no longer saves bulk rows itself", () => {
    const scoreAll = page.slice(page.indexOf("async function scoreAll("));
    const body = scoreAll.slice(0, scoreAll.indexOf("async function saveAsRequisitionWeights"));
    expect(body).not.toContain("persistMatchResult");
    expect(fns).toContain("scoreAndSaveRow(");
  });

  test("rows go a chunk at a time and progress moves per chunk", () => {
    expect(page).toContain("const SCORE_CHUNK_SIZE = 5;");
    expect(page).toContain("i += SCORE_CHUNK_SIZE");
    expect(page).toContain("targets.slice(i, i + SCORE_CHUNK_SIZE)");
    expect(page).toContain("done: Math.min(total, i + chunk.length)");
    expect(page).toContain("`Scoring ${bulk.done}/${bulk.total}`");
  });

  test("a lost connection and an expired session stop with plain messages", () => {
    expect(page).toContain(
      "Connection lost — ${saved} of ${total} were scored and saved; run again to finish the rest.",
    );
    expect(page).toContain(
      "Your session expired — sign in again; ${saved} of ${total} were saved.",
    );
    expect(page).toMatch(/unauthori\[sz\]ed/);
    expect(page).toContain('href="/"');
  });

  test("rows another run holds are counted apart from failures", () => {
    expect(page).toContain("if (row.busy) busy += 1;");
    expect(page).toContain("are being scored by another run.");
  });
});

describe("scoring in progress on return (TC-14)", () => {
  test("the page asks the server and keeps Score buttons off while it runs", () => {
    expect(page).toContain("useServerFn(scoringInProgress)");
    expect(page).toContain("(started by another run or before you left)");
    expect(page).toMatch(
      /refetchInterval: \(q\) => \(\(q\.state\.data\?\.count \?\? 0\) > 0 \? 5000/,
    );
    expect(page.match(/scoringElsewhere > 0/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  test("the server function is org-scoped", () => {
    const fn = fns.slice(fns.indexOf("export const scoringInProgress"));
    expect(fn.slice(0, 400)).toContain("requireOrg");
    const lease = readFileSync("src/lib/scoring-lease.server.ts", "utf8");
    const core = lease.slice(lease.indexOf("export async function scoringInProgressFor"));
    expect(core).toContain("eq(applications.orgId, orgId)");
  });
});

describe("In pipeline filter agrees with what it shows (TC-3, TC-16)", () => {
  test("the fit floor reads the shown score on ranked roles too, plus the experience band", () => {
    const shown = page.slice(page.indexOf("const shownPipeline = useMemo("));
    const body = shown.slice(0, shown.indexOf("}, [pipeline, minFit, expBand]);"));
    expect(body).not.toContain("inRanking");
    expect(body).toContain("row.live?.overall_score ?? row.stored?.overall_score;");
    // An unscored applicant has no score to filter by and stays listed.
    expect(body).toContain("shown != null && shown < floor");
    expect(body).toContain("years >= lo && years <= hi");
  });
});

describe("pool list and Add top N (TC-16, TC-17, TC-44)", () => {
  test("the list says how many it shows and can show all", () => {
    expect(page).toContain("Showing {suggestedPool.length} of {poolMatches.length}");
    expect(page).toContain('"Show all"');
  });

  test("Add top N adds exactly N, after a confirmation, and reports the server's count", () => {
    expect(page).toContain("Add top {topN}");
    expect(page).toContain("poolMatches.slice(0, topN)");
    expect(page).toContain("to this role's pipeline? Nothing is sent to them.");
    expect(page).toContain("`${out.added} candidate${out.added === 1 ?");
  });

  test("a closed role cannot be added to", () => {
    expect(page).toContain("disabled={addingFromPool || topN === 0 || roleClosed}");
    expect(page).toContain("This role is closed, so no one can be added.");
  });
});

describe("weights (NEW-R10, TC-8) and kept overrides (TC-35)", () => {
  test("page weights are labelled and can be saved to the requisition", () => {
    expect(page).toContain(
      "These weights apply to scoring runs on this page only; the requisition keeps its saved",
    );
    expect(page).toContain("Save as this requisition's weights");
    expect(page).toContain("await saveRequisitionWeights({");
  });

  test("saving weights refreshes the requisition list everywhere", () => {
    expect(page).toContain('await qc.invalidateQueries({ queryKey: ["requisitions"] });');
    const save = reqPage.slice(reqPage.indexOf("async function saveWeights("));
    expect(save.slice(0, 1600)).toContain('qc.invalidateQueries({ queryKey: ["requisitions"] });');
  });

  test("a kept override asks for review", () => {
    expect(page).toContain("Override kept from the previous score — review it.");
    expect(page).toContain("stored.override_kept");
  });
});

describe("phone width and fresh requisitions (TC-61, TC-64, TC-22)", () => {
  test("the page grid and wide pieces fit a 390 px screen", () => {
    expect(page).toContain(
      "grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[22rem_minmax(0,1fr)]",
    );
    expect(page).toContain("w-[min(22rem,calc(100vw-2rem))]");
    expect(page).not.toContain('className="max-h-80 w-[22rem]');
    expect(page).toContain('<div className="flex flex-wrap gap-2">');
  });

  test("the pool meta line drops empty parts instead of dangling separators", () => {
    expect(page).toContain('.filter(Boolean)\n    .join(" · ");');
    expect(page).toContain("{metaLine([");
  });

  test("the requisition picker refetches the list when opened and on focus", () => {
    expect(page).toContain("refetchOnWindowFocus: true");
    expect(page).toContain("if (open) void reqs.refetch();");
  });
});
