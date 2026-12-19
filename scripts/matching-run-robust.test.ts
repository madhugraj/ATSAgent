/**
 * Bulk scoring that survives the browser (src/lib/match-persist.server.ts):
 * the server saves each scored row itself inside the scoring claim (NEW-R8,
 * R9, R15, R21), never saves a score already on record, never writes the same
 * score twice when two runs finish together (NEW-R16), keeps a recruiter's
 * override across a re-score (TC-35); the "scoring in progress" check is
 * org-scoped (TC-14); a closed role takes no new candidates (TC-44).
 *
 * Run: DATABASE_URL=<disposable local db> bun test scripts/matching-run-robust.test.ts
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
import { and, eq, sql } from "drizzle-orm";

const { db } = await import("../src/server/db");
const S = await import("../drizzle/schema");
const { scoreAndSaveRow, persistMatchCore, applicationSubject, withApplicationSubject } =
  await import("../src/lib/match-persist.server");
const { currentAiSubject } = await import("../src/server/agents/context");
const { persistDataFor } = await import("../src/lib/match-persist");
const { scoringInProgressFor } = await import("../src/lib/scoring-lease.server");
const { addApplicationsCore, CLOSED_ROLE_ADD_MESSAGE } = await import("../src/lib/pipeline.server");

const stamp = Date.now();
let orgId = "";
let otherOrgId = "";
let reqId = "";
let closedReqId = "";
let appId = "";
let app2Id = "";
let candId = "";

const W = { skills: 40, experience: 15, career: 10, impact: 10, education: 10, social: 15 };

/** A scored result in the wire shape, as scoreCandidate returns it (no model id). */
function wire(overall: number) {
  return {
    skills_score: overall,
    experience_score: overall,
    career_score: overall,
    impact_score: overall,
    innovation_score: overall,
    impact_innovation_score: overall,
    education_score: overall,
    social_score: 0,
    overall_score: overall,
    weights: W,
    matched_skills: ["Java"],
    missing_skills: [],
    rationale: "test",
    risk_flags: [],
    custom_scores: [],
    recommendation: "hold" as const,
    career: { metrics: {}, assessment: { flags: [] }, history: [] },
    impact: { highlights: [], innovation_signals: [], rationale: "" },
    social: { blended: 0, basis: "", signals: [], cached: true },
    logistics: null,
    contributions: [],
  } as never;
}

const inputs = (cv: string) => ({
  jd: { title: "Java Engineer", mustHave: [] },
  candidate: { name: "Run Person", resumeText: cv, skills: ["Java"] },
  weights: W,
  customDimensions: [],
  includeSocial: false,
});

async function rowsFor(applicationId: string) {
  return db
    .select()
    .from(S.matchScores)
    .where(and(eq(S.matchScores.applicationId, applicationId), eq(S.matchScores.orgId, orgId)));
}

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  const [org] = await db
    .insert(S.organizations)
    .values({ name: "Run A", slug: `run-a-${stamp}`, status: "active" })
    .returning();
  const [other] = await db
    .insert(S.organizations)
    .values({ name: "Run B", slug: `run-b-${stamp}`, status: "active" })
    .returning();
  orgId = org!.id;
  otherOrgId = other!.id;
  const [req] = await db
    .insert(S.requisitions)
    .values({ orgId, code: `RUN-${stamp}-1`, title: "Java Engineer", status: "approved" })
    .returning();
  reqId = req!.id;
  const [closed] = await db
    .insert(S.requisitions)
    .values({ orgId, code: `RUN-${stamp}-2`, title: "Closed role", status: "closed" })
    .returning();
  closedReqId = closed!.id;
  const [cand] = await db
    .insert(S.candidates)
    .values({ orgId, fullName: "Run Person", email: `run-${stamp}@x.test`, skills: ["Java"] })
    .returning();
  candId = cand!.id;
  const [cand2] = await db
    .insert(S.candidates)
    .values({ orgId, fullName: "Run Two", email: `run2-${stamp}@x.test`, skills: ["Java"] })
    .returning();
  const [a1] = await db
    .insert(S.applications)
    .values({ orgId, requisitionId: reqId, candidateId: cand!.id, stage: "shortlisted" })
    .returning();
  const [a2] = await db
    .insert(S.applications)
    .values({ orgId, requisitionId: reqId, candidateId: cand2!.id, stage: "shortlisted" })
    .returning();
  appId = a1!.id;
  app2Id = a2!.id;
});

afterAll(async () => {
  for (const id of [orgId, otherOrgId].filter(Boolean))
    await db.delete(S.organizations).where(eq(S.organizations.id, id));
});

describe("bulk run saves on the server", () => {
  test("a scored row is saved without the browser, inside the claim", async () => {
    const out = await scoreAndSaveRow(orgId, appId, inputs("Java 6 years"), async () => wire(55));
    expect(out.busy).toBe(false);
    if (out.busy) return;
    expect(out.saved).toBe(true);
    const rows = await rowsFor(appId);
    expect(rows.length).toBe(1);
    expect(rows[0]!.overallScore).toBe(55);
    expect(rows[0]!.inputHash).toBe(out.run.fingerprint);
    // The claim is released when the run ends.
    const [a] = await db
      .select({ at: S.applications.scoringStartedAt })
      .from(S.applications)
      .where(eq(S.applications.id, appId));
    expect(a!.at).toBeNull();
  });

  test("nothing changed: the kept score is current and is not saved again", async () => {
    let called = 0;
    const out = await scoreAndSaveRow(orgId, appId, inputs("Java 6 years"), async () => {
      called++;
      return wire(70);
    });
    expect(out.busy).toBe(false);
    if (out.busy) return;
    expect(out.run.current).toBe(true);
    expect(out.saved).toBe(false);
    expect(called).toBe(0);
    expect((await rowsFor(appId)).length).toBe(1);
  });

  test("a row another run holds is refused as busy, not saved", async () => {
    await db
      .update(S.applications)
      .set({ scoringStartedAt: sql`now()` })
      .where(and(eq(S.applications.id, app2Id), eq(S.applications.orgId, orgId)));
    const out = await scoreAndSaveRow(orgId, app2Id, inputs("Java 2 years"), async () => wire(50));
    expect(out.busy).toBe(true);
    expect((await rowsFor(app2Id)).length).toBe(0);
    await db
      .update(S.applications)
      .set({ scoringStartedAt: null })
      .where(and(eq(S.applications.id, app2Id), eq(S.applications.orgId, orgId)));
  });
});

describe("no duplicate score rows (NEW-R16)", () => {
  test("two saves of the same score at once write one row", async () => {
    const hash = "a".repeat(64);
    const data = persistDataFor(app2Id, wire(52), hash, { freshSocialOnly: true });
    const outs = await Promise.all([
      persistMatchCore(orgId, data),
      persistMatchCore(orgId, data),
      persistMatchCore(orgId, data),
    ]);
    expect(outs.filter((o) => o.saved).length).toBe(1);
    expect((await rowsFor(app2Id)).length).toBe(1);
  });

  test("a different score is still saved", async () => {
    await persistMatchCore(
      orgId,
      persistDataFor(app2Id, wire(58), "b".repeat(64), { freshSocialOnly: true }),
    );
    expect((await rowsFor(app2Id)).length).toBe(2);
  });
});

describe("recruiter override survives a re-score (TC-35)", () => {
  test("the previous score's override and reason are carried and marked kept", async () => {
    const [latest] = (await rowsFor(appId)).sort((a, b) => +b.computedAt - +a.computedAt);
    await db
      .update(S.matchScores)
      .set({ recruiterOverride: "select", overrideReason: "Strong referral from the team lead" })
      .where(eq(S.matchScores.id, latest!.id));
    const out = await scoreAndSaveRow(orgId, appId, inputs("Java 7 years, changed"), async () =>
      wire(48),
    );
    expect(out.busy).toBe(false);
    if (out.busy) return;
    expect(out.saved).toBe(true);
    expect(out.overrideKept).toBe(true);
    const [now] = (await rowsFor(appId)).sort((a, b) => +b.computedAt - +a.computedAt);
    expect(now!.overallScore).toBe(48);
    expect(now!.recruiterOverride).toBe("select");
    expect(now!.overrideReason).toBe("Strong referral from the team lead");
    expect(now!.overrideKept).toBe(true);
  });
});

describe("auto-shortlist respects people and runs once (review findings)", () => {
  async function appliedApp(name: string) {
    const [c] = await db
      .insert(S.candidates)
      .values({ orgId, fullName: name, email: `${name.replace(/ /g, "")}-${stamp}@x.test` })
      .returning();
    const [a] = await db
      .insert(S.applications)
      .values({ orgId, requisitionId: reqId, candidateId: c!.id, stage: "applied" })
      .returning();
    return a!.id;
  }
  const select = (overall: number) =>
    ({ ...(wire(overall) as object), recommendation: "select" }) as never;
  const stageOf = async (id: string) =>
    (
      await db
        .select({ stage: S.applications.stage })
        .from(S.applications)
        .where(eq(S.applications.id, id))
    )[0]!.stage;

  test("a carried 'reject' override is never auto-shortlisted against", async () => {
    const id = await appliedApp("Override Reject");
    await persistMatchCore(orgId, {
      ...persistDataFor(id, wire(40), "c".repeat(64), { freshSocialOnly: true }),
      autoShortlist: false,
    });
    await db
      .update(S.matchScores)
      .set({ recruiterOverride: "reject", overrideReason: "Not a fit for this team at all" })
      .where(eq(S.matchScores.applicationId, id));
    await persistMatchCore(
      orgId,
      persistDataFor(id, select(92), "d".repeat(64), { freshSocialOnly: true }),
    );
    expect(await stageOf(id)).toBe("applied");
  });

  test("two saves at once move the stage and journal it once", async () => {
    const id = await appliedApp("Twice Saved");
    await Promise.all([
      persistMatchCore(
        orgId,
        persistDataFor(id, select(91), "e".repeat(64), { freshSocialOnly: true }),
      ),
      persistMatchCore(
        orgId,
        persistDataFor(id, select(93), "f".repeat(64), { freshSocialOnly: true }),
      ),
    ]);
    expect(await stageOf(id)).toBe("shortlisted");
    const events = await db
      .select()
      .from(S.stageEvents)
      .where(and(eq(S.stageEvents.applicationId, id), eq(S.stageEvents.toStage, "shortlisted")));
    expect(events.length).toBe(1);
  });
});

describe("scoring in progress (TC-14)", () => {
  test("counts live claims on this requisition, only for its own organisation", async () => {
    await db
      .update(S.applications)
      .set({ scoringStartedAt: sql`now()` })
      .where(and(eq(S.applications.id, appId), eq(S.applications.orgId, orgId)));
    await db
      .update(S.applications)
      .set({ scoringStartedAt: sql`now() - interval '11 minutes'` })
      .where(and(eq(S.applications.id, app2Id), eq(S.applications.orgId, orgId)));
    expect(await scoringInProgressFor(orgId, reqId)).toEqual({
      count: 1,
      applicationIds: [appId],
    });
    expect((await scoringInProgressFor(otherOrgId, reqId)).count).toBe(0);
    await db
      .update(S.applications)
      .set({ scoringStartedAt: null })
      .where(eq(S.applications.requisitionId, reqId));
    expect((await scoringInProgressFor(orgId, reqId)).count).toBe(0);
  });
});

describe("a closed role takes no new candidates (TC-44)", () => {
  test("adding to a closed requisition is refused with a plain message", async () => {
    await expect(
      addApplicationsCore(
        { orgId, userId: crypto.randomUUID(), memberEmail: "x@x.test" },
        { requisitionId: closedReqId, candidateIds: [candId], source: "talent_pool" },
      ),
    ).rejects.toThrow(CLOSED_ROLE_ADD_MESSAGE);
    const rows = await db
      .select()
      .from(S.applications)
      .where(eq(S.applications.requisitionId, closedReqId));
    expect(rows.length).toBe(0);
  });
});

describe("matching-page AI cost is attributed to the role and candidate", () => {
  test("the scoring call sees the application's role and candidate as its subject", async () => {
    const subject = await applicationSubject(orgId, appId, reqId);
    expect(subject).toEqual({ applicationId: appId, requisitionId: reqId, candidateId: candId });
    let seen: unknown = null;
    await withApplicationSubject(subject, () =>
      scoreAndSaveRow(orgId, appId, inputs("Java 9 years attribution"), async () => {
        seen = currentAiSubject();
        return wire(61);
      }),
    );
    expect(seen).toMatchObject({ applicationId: appId, requisitionId: reqId, candidateId: candId });
    // Outside the scope nothing is attributed.
    expect(currentAiSubject()).toBeUndefined();
  });

  test("another organisation's or another role's application is refused", async () => {
    await expect(applicationSubject(otherOrgId, appId)).rejects.toThrow("Application not found");
    await expect(applicationSubject(orgId, appId, closedReqId)).rejects.toThrow(
      "Application not found",
    );
  });

  test("both matching-page scoring paths run inside the subject", () => {
    const src = readFileSync("src/lib/matching.functions.ts", "utf8");
    expect(src.match(/withApplicationSubject\(subject, \(\) =>/g)?.length).toBe(2);
    expect(src).not.toContain("assertApplicationInOrg");
  });
});
