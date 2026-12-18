/**
 * One score per person and role ("pipeline score wins") and the shortlist Hold
 * (TC-37), against a real database: the same candidate shows the same number
 * in the shortlist rows, the funnel counters and the CSV; a person with no
 * pipeline score keeps the pool ranking, labelled; a hold needs a reason, is
 * filtered, counted, exported and undone.
 *
 * Run: DATABASE_URL=<disposable local db> bun test scripts/shortlist-one-score.test.ts
 */
import { readFileSync } from "node:fs";
try {
  const dotEnv = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
  for (const line of dotEnv.split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !m[1]!.startsWith("DATABASE_URL") && process.env[m[1]!] === undefined)
      process.env[m[1]!] = m[2]!;
  }
} catch {
  // no .env.local — the caller must have exported everything.
}
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

const { db } = await import("../src/server/db");
const S = await import("../drizzle/schema");
const { loadShortlist, matchFunnels, shortlistCsv, recordShortlistDecision } =
  await import("../src/lib/shortlist.functions");
const { parseScoreFloor, holdReasonRefusal } = await import("../src/lib/shortlist");

const stamp = Date.now();
let orgId = "";
let otherOrgId = "";
let reqId = "";
const ids: Record<"piped" | "pool" | "unchecked" | "lowPiped", string> = {
  piped: "",
  pool: "",
  unchecked: "",
  lowPiped: "",
};
const ctx = () => ({
  orgId,
  userId: "00000000-0000-4000-8000-000000000001",
  memberEmail: "recruiter@x.test",
});

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  const [org] = await db
    .insert(S.organizations)
    .values({ name: "One score", slug: `one-score-${stamp}`, status: "active" })
    .returning();
  const [other] = await db
    .insert(S.organizations)
    .values({ name: "Other", slug: `one-score-other-${stamp}`, status: "active" })
    .returning();
  orgId = org!.id;
  otherOrgId = other!.id;
  const [req] = await db
    .insert(S.requisitions)
    .values({ orgId, code: `OS-${stamp}`, title: "Java Engineer", status: "approved" })
    .returning();
  reqId = req!.id;
  await db
    .insert(S.profileMatchRuns)
    .values({ requisitionId: reqId, orgId, poolSize: 4, reviewReach: 10, lastRunAt: new Date() });

  const person = async (key: keyof typeof ids) => {
    const [c] = await db
      .insert(S.candidates)
      .values({ orgId, fullName: `Person ${key}`, email: `${key}-${stamp}@x.test` })
      .returning();
    ids[key] = c!.id;
    return c!.id;
  };
  const rank = (candidateId: string, v: Partial<typeof S.profileMatchScores.$inferInsert>) =>
    db.insert(S.profileMatchScores).values({ orgId, requisitionId: reqId, candidateId, ...v });
  const pipeline = async (candidateId: string, scores: [number, "select" | "hold" | null][]) => {
    const [app] = await db
      .insert(S.applications)
      .values({ orgId, requisitionId: reqId, candidateId })
      .returning();
    let t = Date.now() - 100_000;
    for (const [overallScore, recruiterOverride] of scores)
      await db.insert(S.matchScores).values({
        orgId,
        applicationId: app!.id,
        overallScore,
        recruiterOverride,
        computedAt: new Date((t += 1000)),
      });
  };

  // In the pipeline, scored twice (latest 82, overridden to hold); ranking said 55.
  const piped = await person("piped");
  await rank(piped, { overallScore: 55, reviewStage: "judged", coarseRank: 3 });
  await pipeline(piped, [
    [64, null],
    [82, "hold"],
  ]);
  // Pool only, reviewed by the ranking at 70.
  await rank(await person("pool"), { overallScore: 70, reviewStage: "judged", coarseRank: 2 });
  // Pool only, quick scan 0.9 and not reviewed yet.
  await rank(await person("unchecked"), { coarseScore: "0.900", coarseRank: 1 });
  // In the pipeline at 40 although the ranking said 90: the pipeline score wins.
  const low = await person("lowPiped");
  await rank(low, { overallScore: 90, reviewStage: "judged", coarseRank: 4 });
  await pipeline(low, [[40, null]]);
});

afterAll(async () => {
  await db.delete(S.organizations).where(eq(S.organizations.id, orgId));
  await db.delete(S.organizations).where(eq(S.organizations.id, otherOrgId));
});

/** CSV text into rows of cells (quoted cells, commas inside quotes). */
function parseCsv(text: string) {
  return text.split("\n").map((line) => {
    const cells: string[] = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") {
        cells.push(cur);
        cur = "";
      } else cur += ch;
    }
    cells.push(cur);
    return cells;
  });
}
const csvFor = async (view: { filter?: "all" | "held"; minScore?: number } = {}) => {
  const [header, ...rows] = parseCsv(
    await shortlistCsv(orgId, { requisitionId: reqId, filter: "all", limit: 5000, ...view }),
  );
  return rows.map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i] ?? ""])));
};

describe("pipeline score wins", () => {
  test("shortlist rows show the latest pipeline score with its override, else the ranking, labelled", async () => {
    const { rows } = await loadShortlist(orgId, reqId, "all", 5000);
    const by = Object.fromEntries(rows.map((r) => [r.candidateId, r]));
    expect(by[ids.piped]).toMatchObject({ score: 82, scoreSource: "pipeline", override: "hold" });
    expect(by[ids.lowPiped]).toMatchObject({ score: 40, scoreSource: "pipeline", override: null });
    expect(by[ids.pool]).toMatchObject({ score: 70, scoreSource: "pool_ranking", reviewed: true });
    expect(by[ids.unchecked]).toMatchObject({
      score: 90,
      scoreSource: "pool_ranking",
      reviewed: false,
    });
    // Ordered by that score (checked scores first), then the unchecked.
    expect(rows.map((r) => r.candidateId)).toEqual([
      ids.piped,
      ids.pool,
      ids.lowPiped,
      ids.unchecked,
    ]);
  });

  test("the score floor, the funnel counters and the CSV read the same number", async () => {
    const funnel = (await matchFunnels(orgId, [reqId])).get(reqId)!;
    const probable = await loadShortlist(orgId, reqId, "all", 5000, 60);
    const strong = await loadShortlist(orgId, reqId, "all", 5000, 75);
    expect(probable.rows.map((r) => r.candidateId)).toEqual([ids.piped, ids.pool]);
    expect(strong.rows.map((r) => r.candidateId)).toEqual([ids.piped]);
    expect(funnel.probable).toBe(probable.rows.length);
    expect(funnel.strong).toBe(strong.rows.length);
    expect(funnel.probableInPipeline).toBe(1);
    expect(funnel.best).toBe(82);
    // Custom floor 41 drops the pipeline 40 even though its ranking said 90.
    const custom = await loadShortlist(orgId, reqId, "all", 5000, 41);
    expect(custom.rows.map((r) => r.candidateId)).not.toContain(ids.lowPiped);

    const csv = await csvFor({ minScore: 60 });
    expect(csv.map((r) => [r.name, r.score, r["score source"]])).toEqual([
      ["Person piped", "82", "pipeline (override: hold)"],
      ["Person pool", "70", "pool ranking"],
    ]);
  });

  test("another organisation's scores never leak in", async () => {
    // A newer score row stamped with another organisation is never read.
    const [app] = await db
      .select({ id: S.applications.id })
      .from(S.applications)
      .where(and(eq(S.applications.orgId, orgId), eq(S.applications.candidateId, ids.piped)));
    await db.insert(S.matchScores).values({
      orgId: otherOrgId,
      applicationId: app!.id,
      overallScore: 99,
      computedAt: new Date(),
    });
    const { rows, funnel } = await loadShortlist(orgId, reqId, "all", 5000);
    expect(rows.find((r) => r.candidateId === ids.piped)?.score).toBe(82);
    expect(funnel.best).toBe(82);
    expect((await matchFunnels(otherOrgId, [reqId])).get(reqId)).toBeUndefined();
  });
});

describe("hold with a reason (TC-37)", () => {
  test("a hold without a 10-character reason is refused", async () => {
    expect(holdReasonRefusal("held", "  too short ")).toMatch(/at least 10/); // 9 after trimming
    expect(holdReasonRefusal("held", "ten chars!")).toBeNull();
    expect(holdReasonRefusal("held", "short")).toMatch(/at least 10/);
    expect(holdReasonRefusal("held", "         ")).toMatch(/at least 10/);
    expect(holdReasonRefusal("shortlisted", null)).toBeNull();
    await expect(
      recordShortlistDecision(ctx(), {
        requisitionId: reqId,
        candidateId: ids.pool,
        decision: "held",
        note: "later",
      }),
    ).rejects.toThrow(/at least 10/);
  });

  test("held is stored with its reason, filtered, counted and exported; nothing joins the pipeline", async () => {
    await recordShortlistDecision(ctx(), {
      requisitionId: reqId,
      candidateId: ids.pool,
      decision: "held",
      note: "Waiting for the notice period answer",
    });
    const held = await loadShortlist(orgId, reqId, "held", 5000);
    expect(held.rows.map((r) => [r.candidateId, r.decision, r.decisionNote])).toEqual([
      [ids.pool, "held", "Waiting for the notice period answer"],
    ]);
    expect(held.funnel.held).toBe(1);
    expect((await loadShortlist(orgId, reqId, "open", 5000)).rows).toHaveLength(3);
    const csv = await csvFor({ filter: "held" });
    expect(csv[0]).toMatchObject({
      decision: "held",
      "decision reason": "Waiting for the notice period answer",
    });
    const apps = await db
      .select()
      .from(S.applications)
      .where(and(eq(S.applications.orgId, orgId), eq(S.applications.candidateId, ids.pool)));
    expect(apps).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 300));
    const audit = await db
      .select()
      .from(S.auditLog)
      .where(and(eq(S.auditLog.orgId, orgId), eq(S.auditLog.action, "shortlist.held")));
    expect(audit).toHaveLength(1);
  });

  test("undo clears the hold and its reason", async () => {
    await recordShortlistDecision(ctx(), {
      requisitionId: reqId,
      candidateId: ids.pool,
      decision: "clear",
    });
    const { rows, funnel } = await loadShortlist(orgId, reqId, "all", 5000);
    expect(rows.find((r) => r.candidateId === ids.pool)).toMatchObject({
      decision: null,
      decisionNote: null,
    });
    expect(funnel.held).toBe(0);
  });
});

describe("custom minimum score (TC-38)", () => {
  test("whole numbers 0–100 only, with a clear message", () => {
    expect(parseScoreFloor("0")).toEqual({ ok: true, value: 0 });
    expect(parseScoreFloor(" 100 ")).toEqual({ ok: true, value: 100 });
    expect(parseScoreFloor("-1")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/from 0 to 100/),
    });
    expect(parseScoreFloor("101")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/from 0 to 100/),
    });
    expect(parseScoreFloor("")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/from 0 to 100/),
    });
    expect(parseScoreFloor("7.5")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/whole number/),
    });
  });
});
