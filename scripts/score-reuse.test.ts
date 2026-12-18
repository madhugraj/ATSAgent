/**
 * Reuse unchanged scores (src/lib/score-reuse.server.ts, migration 0141): a
 * re-score with nothing changed returns the kept score without calling the
 * model; any change to what feeds the score scores afresh; putting the old
 * inputs back returns the old score exactly; another organisation never sees
 * the kept score; the Matching page does not re-save a score already on record.
 *
 * Run: DATABASE_URL=<disposable local db> bun test scripts/score-reuse.test.ts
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
import { eq } from "drizzle-orm";

const { db } = await import("../src/server/db");
const S = await import("../drizzle/schema");
const { withScoreReuse, canonicalJson, scoreFingerprint, reusePeriod } =
  await import("../src/lib/score-reuse.server");

const stamp = Date.now();
let orgId = "";
let otherOrgId = "";
let appId = "";
let otherAppId = "";

const inputs = (weights: Record<string, number>, cv = "Java, Spring Boot, 6 years") => ({
  jd: { title: "Java Backend Engineer", mustHave: ["Java", "Spring Boot"] },
  candidate: { name: "Reuse Person", resumeText: cv, skills: ["Java"] },
  weights,
  customDimensions: [],
  includeSocial: false,
});
const A = { skills: 40, experience: 15, career: 10, impact: 10, education: 10, social: 15 };
const B = { skills: 20, experience: 35, career: 10, impact: 10, education: 10, social: 15 };

/** A fake scorer that would give a different number every call, like the model. */
let calls = 0;
const scorer = () => async () => ({ overall_score: 60 + ++calls });

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  const [org] = await db
    .insert(S.organizations)
    .values({ name: "Reuse A", slug: `reuse-a-${stamp}`, status: "active" })
    .returning();
  const [other] = await db
    .insert(S.organizations)
    .values({ name: "Reuse B", slug: `reuse-b-${stamp}`, status: "active" })
    .returning();
  orgId = org!.id;
  otherOrgId = other!.id;
  for (const [o, set] of [
    [orgId, (id: string) => (appId = id)],
    [otherOrgId, (id: string) => (otherAppId = id)],
  ] as const) {
    const [req] = await db
      .insert(S.requisitions)
      .values({ orgId: o, code: `R-${stamp}-${o.slice(0, 4)}`, title: "Role", status: "approved" })
      .returning();
    const [cand] = await db
      .insert(S.candidates)
      .values({
        orgId: o,
        fullName: "Reuse Person",
        email: `reuse-${o.slice(0, 6)}-${stamp}@x.test`,
      })
      .returning();
    const [app] = await db
      .insert(S.applications)
      .values({ orgId: o, requisitionId: req!.id, candidateId: cand!.id })
      .returning();
    set(app!.id);
  }
});

afterAll(async () => {
  await db.delete(S.organizations).where(eq(S.organizations.id, orgId));
  await db.delete(S.organizations).where(eq(S.organizations.id, otherOrgId));
});

describe("canonical fingerprint input", () => {
  test("key order does not change it; values do", () => {
    expect(canonicalJson({ a: 1, b: { d: 2, c: 3 } })).toBe(
      canonicalJson({ b: { c: 3, d: 2 }, a: 1 }),
    );
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: 2 }));
  });
});

/** What the page does after a score: save it with its fingerprint (persistMatchResult). */
async function save(fingerprint: string | null, overall: number) {
  await db.insert(S.matchScores).values({
    orgId,
    applicationId: appId,
    inputHash: fingerprint,
    overallScore: overall,
    computedAt: new Date(Date.now() + ++saves * 1000),
  });
}
let saves = 0;

describe("withScoreReuse", () => {
  test("first score calls the scorer", async () => {
    const r = await withScoreReuse(orgId, appId, inputs(A), scorer());
    expect(r).toMatchObject({ reused: false, current: false, value: { overall_score: 61 } });
    expect(r.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(calls).toBe(1);
  });

  test("the save never happened: the kept score comes back but is not 'on record', so the page saves it", async () => {
    const r = await withScoreReuse(orgId, appId, inputs(A), scorer());
    expect(r).toMatchObject({ reused: true, current: false, value: { overall_score: 61 } });
    expect(calls).toBe(1);
  });

  test("once saved, nothing changed: the kept score, on record, scorer not called", async () => {
    const fp = (await withScoreReuse(orgId, appId, inputs(A), scorer())).fingerprint;
    await save(fp, 61);
    for (let i = 0; i < 4; i++) {
      const r = await withScoreReuse(orgId, appId, inputs(A), scorer());
      expect(r).toMatchObject({ reused: true, current: true, value: { overall_score: 61 } });
    }
    expect(calls).toBe(1);
  });

  test("a newer score from another path (background scorer, no fingerprint) is what is on record", async () => {
    await save(null, 70);
    const r = await withScoreReuse(orgId, appId, inputs(A), scorer());
    expect(r).toMatchObject({ reused: true, current: false });
    await save(r.fingerprint, 61);
  });

  test("changed weights score afresh; putting them back restores the old score exactly", async () => {
    const changed = await withScoreReuse(orgId, appId, inputs(B), scorer());
    expect(changed).toMatchObject({ reused: false, value: { overall_score: 62 } });
    await save(changed.fingerprint, 62);
    const back = await withScoreReuse(orgId, appId, inputs(A), scorer());
    // Kept, but not the score on record any more (B is), so the page saves it again.
    expect(back).toMatchObject({ reused: true, current: false, value: { overall_score: 61 } });
    await save(back.fingerprint, 61);
    expect((await withScoreReuse(orgId, appId, inputs(A), scorer())).current).toBe(true);
    expect(calls).toBe(2);
  });

  test("a changed CV scores afresh", async () => {
    const r = await withScoreReuse(
      orgId,
      appId,
      inputs(A, "Java, Spring Boot, Kafka, 7 years"),
      scorer(),
    );
    expect(r.reused).toBe(false);
    expect(calls).toBe(3);
  });

  test("social signals the page already holds do not change the fingerprint", async () => {
    const base = inputs(A);
    const withCache = {
      ...base,
      candidate: { ...base.candidate, cachedSocial: [{ provider: "github", score: 80 }] },
    };
    expect(await scoreFingerprint(orgId, withCache)).toBe(await scoreFingerprint(orgId, base));
  });

  test("the fingerprint hashes what the scorer sees: the name alone never changes it", async () => {
    const as = (name: string, email: string) => ({
      ...inputs(A, `${name}\n${email}\nJava, Spring Boot, 6 years`),
      candidate: {
        name,
        resumeText: `${name}\n${email}\nJava, Spring Boot, 6 years`,
        skills: ["Java"],
        education: "B.Tech CS, 2012",
      },
    });
    const one = as("Priya Sharma", "priya.sharma@mail.test");
    const two = {
      ...as("John Miller", "john.miller@mail.test"),
      candidate: {
        ...as("John Miller", "john.miller@mail.test").candidate,
        education: "B.Tech CS, 1998",
      },
    };
    expect(await scoreFingerprint(orgId, two)).toBe(await scoreFingerprint(orgId, one));
    // A real change to the evidence still changes it.
    const more = { ...one, candidate: { ...one.candidate, skills: ["Java", "Kafka"] } };
    expect(await scoreFingerprint(orgId, more)).not.toBe(await scoreFingerprint(orgId, one));
  });

  test("a kept score belongs to its period: the month, or 14 days with social signals", () => {
    const d = (iso: string) => new Date(iso);
    expect(reusePeriod(false, d("2026-12-01T00:00:00Z"))).toBe(
      reusePeriod(false, d("2026-12-31T23:00:00Z")),
    );
    expect(reusePeriod(false, d("2026-12-31T23:00:00Z"))).not.toBe(
      reusePeriod(false, d("2027-01-01T01:00:00Z")),
    );
    expect(reusePeriod(true, d("2026-12-01T00:00:00Z"))).not.toBe(
      reusePeriod(true, d("2026-12-20T00:00:00Z")),
    );
  });

  test("another organisation never gets this organisation's kept score", async () => {
    const r = await withScoreReuse(otherOrgId, otherAppId, inputs(A), scorer());
    expect(r.reused).toBe(false);
    const rows = await db
      .select({ orgId: S.matchScoreCache.orgId })
      .from(S.matchScoreCache)
      .where(eq(S.matchScoreCache.applicationId, appId));
    expect(rows.every((x) => x.orgId === orgId)).toBe(true);
  });

  test("the fingerprint covers model, organisation context, period and scorer version", async () => {
    const src = readFileSync("src/lib/score-reuse.server.ts", "utf8");
    for (const part of ["SCORER_VERSION", "resolveAiConfig", "orgContextFor", "reusePeriod("])
      expect(src).toContain(part);
    expect(await scoreFingerprint(orgId, inputs(A))).toBe(await scoreFingerprint(orgId, inputs(A)));
  });
});

describe("wiring", () => {
  const fns = readFileSync("src/lib/matching.functions.ts", "utf8");
  const page = readFileSync("src/routes/matching.tsx", "utf8");
  const persist = readFileSync("src/lib/match-persist.server.ts", "utf8");
  test("single and pipeline scoring go through withScoreReuse inside the scoring claim", () => {
    expect(fns.match(/withScoringClaim\([^)]*\)?[\s\S]{0,120}withScoreReuse\(/g)?.length).toBe(1);
    expect(persist).toMatch(/withScoringClaim\(orgId, applicationId[\s\S]{0,120}withScoreReuse\(/);
  });
  test("the fingerprint is saved with the score, and only a score already on record is skipped", () => {
    // Single score: the page saves unless current. Bulk: the server saves unless current.
    expect(page).toContain("const saved = result.current");
    expect(page).toContain("persistDataFor(applicationId, result, result.fingerprint");
    expect(persist).toContain(
      "if (run.current) return { run, saved: false, overrideKept: false };",
    );
    expect(persist).toContain("const inputHash = data.inputHash ?? null;");
  });
});
