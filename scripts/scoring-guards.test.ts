/**
 * Phase 4 server-side guards against the database: one scoring run at a time
 * per application (the claim on applications.scoring_started_at, migration
 * 0140), an abandoned claim expiring, and a closed requisition never scored by
 * the background scorer (no AI call is made for it).
 *
 * Run: DATABASE_URL=<disposable local db> bun test scripts/scoring-guards.test.ts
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

import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";

// Any AI call here is a failure: a closed requisition must never reach the scorer.
let aiCalls = 0;
const realGateway = await import("../src/lib/ai-gateway.server");
mock.module("../src/lib/ai-gateway.server", () => ({
  ...realGateway,
  aiJson: async () => {
    aiCalls++;
    throw new Error("no AI in this test");
  },
}));

const { db } = await import("../src/server/db");
const S = await import("../drizzle/schema");
const { claimScoring, releaseScoring, withScoringClaim } =
  await import("../src/lib/scoring-lease.server");
const { scoreUnscored } = await import("../src/lib/autoscore.server");

const stamp = Date.now();
let orgId = "";
let otherOrgId = "";
let openApp = "";
let closedReqId = "";

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  const [org] = await db
    .insert(S.organizations)
    .values({ name: "Guards A", slug: `guards-a-${stamp}`, status: "active" })
    .returning();
  const [other] = await db
    .insert(S.organizations)
    .values({ name: "Guards B", slug: `guards-b-${stamp}`, status: "active" })
    .returning();
  orgId = org!.id;
  otherOrgId = other!.id;
  const [open] = await db
    .insert(S.requisitions)
    .values({ orgId, code: `G-${stamp}-1`, title: "Open role", status: "approved" })
    .returning();
  const [closed] = await db
    .insert(S.requisitions)
    .values({ orgId, code: `G-${stamp}-2`, title: "Closed role", status: "closed" })
    .returning();
  closedReqId = closed!.id;
  const [cand] = await db
    .insert(S.candidates)
    .values({ orgId, fullName: "Guard Person", email: `guard-${stamp}@x.test` })
    .returning();
  const [a1] = await db
    .insert(S.applications)
    .values({ orgId, requisitionId: open!.id, candidateId: cand!.id })
    .returning();
  await db
    .insert(S.applications)
    .values({ orgId, requisitionId: closed!.id, candidateId: cand!.id })
    .returning();
  openApp = a1!.id;
});

afterAll(async () => {
  for (const id of [orgId, otherOrgId].filter(Boolean))
    await db.delete(S.organizations).where(eq(S.organizations.id, id));
});

describe("in-flight claim", () => {
  test("a second run on the same application is refused until the first ends", async () => {
    expect(await claimScoring(orgId, openApp)).toBe(true);
    expect(await claimScoring(orgId, openApp)).toBe(false);
    await releaseScoring(orgId, openApp);
    expect(await claimScoring(orgId, openApp)).toBe(true);
    await releaseScoring(orgId, openApp);
  });

  test("another organisation can never claim the application", async () => {
    expect(await claimScoring(otherOrgId, openApp)).toBe(false);
  });

  test("an abandoned claim expires", async () => {
    await db
      .update(S.applications)
      .set({ scoringStartedAt: sql`now() - interval '11 minutes'` })
      .where(and(eq(S.applications.id, openApp), eq(S.applications.orgId, orgId)));
    expect(await claimScoring(orgId, openApp)).toBe(true);
    await releaseScoring(orgId, openApp);
  });

  test("withScoringClaim runs once and releases, even when the run throws", async () => {
    let inner: { busy: boolean } | undefined;
    const outer = await withScoringClaim(orgId, openApp, async () => {
      inner = await withScoringClaim(orgId, openApp, async () => "second");
      return "first";
    });
    expect(outer).toEqual({ busy: false, value: "first" });
    expect(inner).toEqual({ busy: true });
    await expect(
      withScoringClaim(orgId, openApp, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await claimScoring(orgId, openApp)).toBe(true);
    await releaseScoring(orgId, openApp);
  });
});

describe("closed requisitions", () => {
  test("the background scorer never scores a closed requisition", async () => {
    aiCalls = 0;
    const out = await scoreUnscored({ orgId, requisitionId: closedReqId });
    expect(out.scored).toBe(0);
    expect(out.outcomes).toEqual([]);
    expect(aiCalls).toBe(0);
    const scores = await db
      .select({ id: S.matchScores.id })
      .from(S.matchScores)
      .where(eq(S.matchScores.orgId, orgId));
    expect(scores).toEqual([]);
  });

  test("a held claim makes the background scorer leave the application for later", async () => {
    expect(await claimScoring(orgId, openApp)).toBe(true);
    aiCalls = 0;
    const out = await scoreUnscored({ orgId });
    expect(aiCalls).toBe(0);
    expect(out.outcomes.map((o) => o.status)).toEqual(["deferred"]);
    expect(out.outcomes[0]!.detail).toContain("Already being scored");
    await releaseScoring(orgId, openApp);
  });
});
