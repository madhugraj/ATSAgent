/**
 * Profile matching (plan row 8, C1): the evidence pass ranks demonstrated
 * evidence above listed above bare text; experience/location factors; the
 * requirement review only counts citations that resolve to the candidate's own
 * claims; the overall score is computed in code; reruns only re-review
 * candidates whose profile changed; unapproved or unprofiled requisitions are
 * not ranked; the pool excludes merged, non-consented and role-only people.
 * Weights are the requisition's own: skills → must/nice, experience, and
 * career / impact / education / custom dimensions judged with verified
 * citations; a weight change re-scores without AI, a dimension change re-reviews.
 *
 * Run: DATABASE_URL=<disposable local db> bun test scripts/profile-match.test.ts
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
import { and, eq } from "drizzle-orm";

let judgeCalls = 0;
const realGateway = await import("../src/lib/ai-gateway.server");
mock.module("../src/lib/ai-gateway.server", () => ({
  ...realGateway,
  aiJson: async (opts: {
    prompt: string;
    feature: string;
    schema?: { parse: (v: unknown) => unknown };
  }) => {
    let raw: unknown;
    if (opts.feature === "profile_match") {
      judgeCalls++;
      // Cite C1 for R1 when the profile mentions e-commerce; also cite a fake id.
      const has = /e-commerce/i.test(opts.prompt.split("candidate_profile")[1] ?? "");
      raw = {
        requirements: [
          { id: "R1", verdict: has ? "met" : "missing", claimIds: has ? ["C1", "C99"] : [] },
          { id: "R2", verdict: "met", claimIds: ["C99"] },
        ],
        // Every dimension: met for the e-commerce profile, citing C1 (and one invented id).
        dimensions: Array.from(opts.prompt.matchAll(/\b(D\d+) \[dimension\]/g)).map((m) => ({
          id: m[1],
          verdict: has ? "met" : "missing",
          claimIds: has ? ["C1", "C77"] : [],
        })),
        knockouts: [],
        rationale: has ? "Strong e-commerce evidence." : "No e-commerce evidence.",
      };
    } else raw = { expansions: [] };
    return { ok: true, data: opts.schema ? opts.schema.parse(raw) : raw };
  },
}));

let extractCalls = 0;
const realJdImport = await import("../src/lib/jd-import.server");
mock.module("../src/lib/jd-import.server", () => ({
  ...realJdImport,
  extractRequirementProfile: async (_orgId: string, text: string) => {
    extractCalls++;
    return /UNREADABLE/.test(text) ? null : (REQ as never);
  },
}));

const { db } = await import("../src/server/db");
const S = await import("../drizzle/schema");
const pm = await import("../src/server/candidates/profile-match.server");

const stamp = Date.now();
let orgA: string;
let reqId: string;

const REQ = {
  title: "Seller Growth Executive",
  roleFamily: "sales",
  seniority: "ic",
  sector: "e-commerce",
  employmentType: "permanent",
  location: { city: "London", country: "UK", remotePolicy: "hybrid" },
  rightToWork: null,
  languages: [],
  experienceYears: { min: null, max: 5 },
  mustHave: ["Direct e-commerce experience", "B2B sales acumen"],
  niceToHave: [],
  responsibilities: [],
  hiringClient: null,
  jobCode: null,
  pay: { status: "unknown" },
  suspectedPromptInjection: false,
} as const;

async function person(
  name: string,
  over: Partial<typeof S.candidates.$inferInsert>,
  claims: [string, "demonstrated" | "listed", string][],
) {
  const [c] = await db
    .insert(S.candidates)
    .values({
      orgId: orgA,
      fullName: name,
      email: `${name.replace(/\s/g, "")}-${stamp}@x.test`,
      ...over,
    })
    .returning();
  if (claims.length) {
    const [v] = await db
      .insert(S.candidateCvVersions)
      .values({
        orgId: orgA,
        candidateId: c!.id,
        source: "upload",
        parsedText: "x",
        extractionStatus: "done",
      })
      .returning();
    await db.insert(S.candidateClaims).values(
      claims.map(([value, strength, passage]) => ({
        orgId: orgA,
        candidateId: c!.id,
        versionId: v!.id,
        claimType: "skill" as const,
        rawValue: value,
        normalisedValue: value.toLowerCase(),
        evidenceStrength: strength,
        passage,
      })),
    );
  }
  return c!;
}

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  orgA = (
    await db
      .insert(S.organizations)
      .values({ name: "PM A", slug: `pm-a-${stamp}`, status: "active" })
      .returning()
  )[0]!.id;
  reqId = (
    await db
      .insert(S.requisitions)
      .values({
        orgId: orgA,
        title: "Seller Growth Executive",
        code: `PM-${stamp}`,
        status: "approved",
      } as never)
      .returning()
  )[0]!.id;
  await db
    .insert(S.jdRequirementProfiles)
    .values({ orgId: orgA, requisitionId: reqId, profile: REQ as never });
});

afterAll(async () => {
  if (orgA) {
    await db.delete(S.auditLog).where(eq(S.auditLog.orgId, orgA));
    await db.delete(S.organizations).where(eq(S.organizations.id, orgA));
  }
});

describe("review reach", () => {
  const ids = Array.from({ length: 10 }, (_, i) => `c${i}`);
  test("starts at the top K and grows while the last stretch held a strong fit", () => {
    const m = new Map<string, number | null>();
    expect(pm.reviewReach(ids, m, 3, 3)).toBe(3); // nothing reviewed yet
    for (const id of ids.slice(0, 3)) m.set(id, 50);
    expect(pm.reviewReach(ids, m, 3, 3)).toBe(3); // no strong fit in the top 3: stop
    m.set("c2", pm.STRONG_FIT);
    expect(pm.reviewReach(ids, m, 3, 3)).toBe(6); // a strong fit: look further
    for (const id of ids.slice(3, 6)) m.set(id, 40);
    expect(pm.reviewReach(ids, m, 3, 3)).toBe(6); // next stretch had none: stop there
    m.set("c5", 90);
    m.set("c6", 80);
    expect(pm.reviewReach(ids, m, 3, 3)).toBe(9); // the stretch must be fully reviewed to go on
  });
});

describe("evidence pass", () => {
  test("fallback terms pull matchable phrases out of a requirement sentence", () => {
    const t = pm.fallbackTerms(
      "Proven B2B sales acumen, ideally gained within e-commerce or online marketplace",
    );
    expect(t).toContain("b2b sales acumen");
    expect(t.some((x) => x.includes("e-commerce"))).toBe(true);
  });

  test("demonstrated beats listed beats text-only", () => {
    const w = pm.normaliseWeights(null);
    const ex = [
      { requirement: "Direct e-commerce experience", kind: "must" as const, terms: ["e-commerce"] },
    ];
    const mk = (strength: "demonstrated" | "listed" | null, text = "") => ({
      id: strength ?? "t",
      experienceYears: 3,
      location: "London",
      text,
      stamp: "",
      claims: strength
        ? [
            {
              id: "c",
              versionId: "v",
              type: "skill",
              value: "E-commerce",
              key: "e-commerce",
              passage: "e-commerce",
              strength,
            },
          ]
        : [],
    });
    const r = (c: ReturnType<typeof mk>) => pm.coarseScore(c, REQ as never, ex, w, []).score;
    expect(r(mk("demonstrated"))).toBeGreaterThan(r(mk("listed")));
    expect(r(mk("listed"))).toBeGreaterThan(r(mk(null, "did some e-commerce")));
    expect(r(mk(null, "did some e-commerce"))).toBeGreaterThan(r(mk(null, "")));
  });

  test("the overall score comes from verdicts in code", () => {
    const w = pm.normaliseWeights({ must: 1, nice: 0, experience: 0, sector: 0, location: 0 });
    const coarse = { candidateId: "x", score: 0, factors: [], requirementHits: [], knockouts: [] };
    const met = pm.scoreFromVerdicts(
      [
        {
          requirement: "a",
          kind: "must",
          verdict: "met",
          strength: "demonstrated",
          evidence: [],
          note: null,
        },
      ],
      coarse,
      w,
    );
    const partial = pm.scoreFromVerdicts(
      [
        {
          requirement: "a",
          kind: "must",
          verdict: "partial",
          strength: "listed",
          evidence: [],
          note: null,
        },
      ],
      coarse,
      w,
    );
    expect(met.overall).toBe(100);
    expect(partial.overall).toBe(30);
  });
});

describe("review output", () => {
  test("the model's own field names and long citation lists are accepted", () => {
    const out = pm.JudgeSchema.parse({
      requirements: [
        {
          requirement_id: "R1",
          verdict: "Met",
          supporting_claims: ["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8"],
        },
        { id: "R2", verdict: "missing", supporting_claims: [] },
      ],
      dimensions: [{ dimension_id: "D1", verdict: "partial", claim_ids: ["C2"] }],
      rationale: "Strong delivery record.",
    });
    expect(out.requirements[0]).toMatchObject({ id: "R1", verdict: "met" });
    expect(out.requirements[0]!.claimIds).toHaveLength(6);
    expect(out.dimensions[0]).toMatchObject({ id: "D1", claimIds: ["C2"] });
  });
});

describe("requisition weights", () => {
  const base = { skills: 40, experience: 15, career: 10, impact: 10, education: 10, social: 15 };
  test("skills splits into must/nice, social is redistributed, 0 switches a dimension off", () => {
    const { weights, dimensions } = pm.weightsFromRequisition({
      ...base,
      impact: 0,
      custom: [{ key: "loc", label: "Location fit", hint: "Lives near the site", weight: 5 }],
    });
    expect(weights["social"]).toBeUndefined();
    expect(weights["impact"]).toBeUndefined();
    expect(weights["must"]! / weights["nice"]!).toBeCloseTo(3);
    expect(dimensions.map((d) => d.key)).toEqual(["career", "education", "custom:loc"]);
    const total = Object.values(weights).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1);
  });

  test("a dimension change changes the stamp; a weight change does not", () => {
    const a = pm.weightsFromRequisition({ ...base, custom: [] }).dimensions;
    const b = pm.weightsFromRequisition({ ...base, career: 30, custom: [] }).dimensions;
    const c = pm.weightsFromRequisition({
      ...base,
      custom: [{ key: "x", label: "Compliance", hint: "Regulated industry", weight: 5 }],
    }).dimensions;
    expect(pm.dimensionsStamp(a)).toBe(pm.dimensionsStamp(b));
    expect(pm.dimensionsStamp(a)).not.toBe(pm.dimensionsStamp(c));
  });

  test("any weight change makes a finished ranking outdated; unknown or running never is", () => {
    const now = { ...base, custom: [] };
    const stamp = pm.weightsStamp(now);
    expect(pm.weightsStale({ status: "idle", weightsStamp: stamp }, now)).toBe(false);
    expect(pm.weightsStale({ status: "idle", weightsStamp: stamp }, { ...now, skills: 45 })).toBe(
      true,
    );
    expect(pm.weightsStale({ status: "queued", weightsStamp: stamp }, { ...now, skills: 45 })).toBe(
      false,
    );
    expect(pm.weightsStale({ status: "idle", weightsStamp: "" }, { ...now, skills: 45 })).toBe(
      false,
    );
  });
});

describe("a ranking run", () => {
  test("ranks the eligible pool, verifies citations, and re-reviews only changed profiles", async () => {
    const strong = await person("Strong One", { location: "London, UK", experienceYears: "4" }, [
      ["E-commerce", "demonstrated", "Grew e-commerce sellers on the marketplace"],
    ]);
    const weak = await person("Weak One", { location: "Paris", experienceYears: "4" }, [
      ["Retail", "listed", "Retail"],
    ]);
    const merged = await person("Merged One", { mergedIntoId: strong.id }, []);
    const roleOnly = await person("Role Only", { poolUse: "role_only" }, []);

    judgeCalls = 0;
    const out = await pm.runRequisitionMatch(orgA, reqId, { topK: 10 });
    expect(out.status).toBe("done");
    expect(out.pool).toBe(2); // merged and role-only people are not in the pool
    const rows = await db
      .select()
      .from(S.profileMatchScores)
      .where(eq(S.profileMatchScores.requisitionId, reqId));
    const ids = rows.map((r) => r.candidateId);
    expect(ids).not.toContain(merged.id);
    expect(ids).not.toContain(roleOnly.id);
    const s = rows.find((r) => r.candidateId === strong.id)!;
    const w = rows.find((r) => r.candidateId === weak.id)!;
    expect(s.reviewStage).toBe("judged");
    expect(s.overallScore!).toBeGreaterThan(w.overallScore ?? 0);
    // R1 cites C1 (real) and C99 (invented): only the real claim is evidence.
    expect(s.requirements[0]!.evidence).toHaveLength(1);
    // R2 cites only an invented id: no evidence → missing.
    expect(s.requirements[1]!.verdict).toBe("missing");
    expect(s.rationale).toContain("e-commerce");

    const before = judgeCalls;
    await pm.runRequisitionMatch(orgA, reqId, { topK: 10 });
    expect(judgeCalls).toBe(before); // nothing changed, nothing re-reviewed
  });

  test("custom dimensions are judged with verified citations and weights re-score without AI", async () => {
    const custom = [
      { key: "mkt", label: "Marketplace", hint: "Worked on a marketplace", weight: 20 },
    ];
    await db
      .update(S.requisitions)
      .set({ customWeights: custom, weightSkills: 20 } as never)
      .where(eq(S.requisitions.id, reqId));
    judgeCalls = 0;
    await pm.runRequisitionMatch(orgA, reqId, { topK: 10 });
    expect(judgeCalls).toBeGreaterThan(0); // a new dimension re-reviews
    const strongRow = (
      await db
        .select()
        .from(S.profileMatchScores)
        .where(eq(S.profileMatchScores.requisitionId, reqId))
    ).find((r) => r.rationale?.includes("Strong"))!;
    const dim = strongRow.requirements.find((q) => q.key === "custom:mkt")!;
    expect(dim.kind).toBe("dimension");
    expect(dim.verdict).toBe("met");
    expect(dim.evidence).toHaveLength(1); // C77 was invented
    expect(strongRow.factors.find((f) => f.key === "custom:mkt")?.label).toBe("Marketplace");
    const before = strongRow.overallScore;

    // Weight-only change: re-scored from the saved verdicts, no AI call.
    await db
      .update(S.requisitions)
      .set({ customWeights: [{ ...custom[0]!, weight: 60 }] } as never)
      .where(eq(S.requisitions.id, reqId));
    judgeCalls = 0;
    await pm.runRequisitionMatch(orgA, reqId, { topK: 10 });
    expect(judgeCalls).toBe(0);
    const [after] = await db
      .select()
      .from(S.profileMatchScores)
      .where(
        and(
          eq(S.profileMatchScores.requisitionId, reqId),
          eq(S.profileMatchScores.candidateId, strongRow.candidateId),
        ),
      );
    expect(after!.overallScore).not.toBe(before);
  });

  test("every likely match is reviewed beyond the top K, a batch per run", async () => {
    const [r] = await db
      .insert(S.requisitions)
      .values({
        orgId: orgA,
        title: "Seller Growth",
        code: `PML-${stamp}`,
        status: "approved",
      } as never)
      .returning();
    await db
      .insert(S.jdRequirementProfiles)
      .values({ orgId: orgA, requisitionId: r!.id, profile: REQ as never });
    const fits = [];
    for (const n of ["Fit A", "Fit B", "Fit C"])
      fits.push(
        await person(n, { location: "London, UK" }, [
          ["E-commerce", "listed", "Direct e-commerce experience across seller programmes"],
        ]),
      );
    const stray = await person("Stray", { location: "Paris" }, [["Retail", "listed", "Retail"]]);

    judgeCalls = 0;
    // Top K of 1 used to mean one review; now every likely match is reviewed, two per run here.
    const first = await pm.runRequisitionMatch(orgA, r!.id, { topK: 1, batch: 2 });
    expect(first.status).toBe("continuing");
    const [run] = await db
      .select()
      .from(S.profileMatchRuns)
      .where(eq(S.profileMatchRuns.requisitionId, r!.id));
    expect(run!.status).toBe("queued");
    const second = await pm.runRequisitionMatch(orgA, r!.id, { topK: 1, batch: 2 });
    expect(second.status).toBe("done");

    const rows = await db
      .select()
      .from(S.profileMatchScores)
      .where(eq(S.profileMatchScores.requisitionId, r!.id));
    for (const f of fits) {
      const row = rows.find((x) => x.candidateId === f.id)!;
      expect(row.likelyMatch).toBe(true);
      expect(row.reviewStage).toBe("judged");
    }
    expect(rows.find((x) => x.candidateId === stray.id)!.likelyMatch).toBe(false);
  });

  test("the funnel and the 60+ list count the same people", async () => {
    const { matchFunnels, loadShortlist } = await import("../src/lib/shortlist.functions");
    const f = (await matchFunnels(orgA, [reqId])).get(reqId)!;
    const scores = await db
      .select()
      .from(S.profileMatchScores)
      .where(eq(S.profileMatchScores.requisitionId, reqId));
    const judged = scores.filter((x) => x.reviewStage === "judged");
    expect(f.checked).toBe(judged.length);
    expect(f.probable).toBe(judged.filter((x) => (x.overallScore ?? 0) >= pm.PROBABLE_FIT).length);
    expect(f.strong).toBe(judged.filter((x) => (x.overallScore ?? 0) >= pm.STRONG_FIT).length);
    const list = await loadShortlist(orgA, reqId, "all", 5000, pm.PROBABLE_FIT);
    expect(list.rows.length).toBe(f.probable);
    expect(list.rows.every((r) => r.reviewed)).toBe(true);
    expect(list.funnel).toEqual(f);
  });

  test("the review reach is saved and grows past the top K while strong fits turn up", async () => {
    const [r] = await db
      .insert(S.requisitions)
      .values({
        orgId: orgA,
        title: "Seller Reach",
        code: `PMR-${stamp}`,
        status: "approved",
      } as never)
      .returning();
    await db
      .insert(S.jdRequirementProfiles)
      .values({ orgId: orgA, requisitionId: r!.id, profile: REQ as never });
    await pm.runRequisitionMatch(orgA, r!.id, { topK: 1, batch: 1 });
    const runs = async () =>
      (
        await db
          .select()
          .from(S.profileMatchRuns)
          .where(eq(S.profileMatchRuns.requisitionId, r!.id))
      )[0]!;
    const first = await runs();
    expect(first.reviewReach).toBeGreaterThanOrEqual(1);
    // Keep running until it settles: the reach never shrinks and the run ends idle.
    let last = first.reviewReach;
    for (let i = 0; i < 40 && (await runs()).status === "queued"; i++) {
      await pm.runRequisitionMatch(orgA, r!.id, { topK: 1, batch: 1 });
      const now = (await runs()).reviewReach;
      expect(now).toBeGreaterThanOrEqual(last);
      last = now;
    }
    expect((await runs()).status).toBe("idle");
  });

  test("an unapproved requisition is not ranked", async () => {
    const [r] = await db
      .insert(S.requisitions)
      .values({ orgId: orgA, title: "Draft", code: `PMD-${stamp}`, status: "draft" } as never)
      .returning();
    expect((await pm.runRequisitionMatch(orgA, r!.id)).status).toBe("not_approved");
    await db
      .update(S.requisitions)
      .set({ status: "approved" } as never)
      .where(eq(S.requisitions.id, r!.id));
    expect((await pm.runRequisitionMatch(orgA, r!.id)).status).toBe("no_profile");
    const any = await db
      .select()
      .from(S.profileMatchScores)
      .where(and(eq(S.profileMatchScores.requisitionId, r!.id)));
    expect(any).toHaveLength(0);
  });
});

describe("JDs written in the app get a requirement profile", () => {
  test("a JD written field by field is read as one text", () => {
    const text = pm.jdText({
      title: "Generative AI Engineer",
      fullText: null,
      purpose: "Build GenAI products.",
      responsibilities: "Ship LLM features.",
      mustHave: ["Python", "LLM APIs"],
      goodToHave: ["Spanish"],
      qualifications: null,
    });
    expect(text).toContain("Title: Generative AI Engineer");
    expect(text).toContain("Must have:\n- Python\n- LLM APIs");
    expect(text).toContain("Good to have:\n- Spanish");
  });

  test("an approved JD with no profile is profiled once and queued; an unreadable one is not retried", async () => {
    const mk = async (code: string, fullText: string) => {
      const [r] = await db
        .insert(S.requisitions)
        .values({ orgId: orgA, title: code, code: `${code}-${stamp}`, status: "approved" } as never)
        .returning();
      const [jd] = await db
        .insert(S.jobDescriptions)
        .values({ orgId: orgA, requisitionId: r!.id, status: "approved", fullText } as never)
        .returning();
      return { req: r!.id, jd: jd!.id };
    };
    const good = await mk("GEN", "Generative AI Engineer. ".repeat(10));
    const bad = await mk("BAD", "UNREADABLE ".repeat(20));

    extractCalls = 0;
    await pm.backfillRequirementProfiles({ limit: 10, orgId: orgA });
    expect(extractCalls).toBe(2);

    const [prof] = await db
      .select()
      .from(S.jdRequirementProfiles)
      .where(eq(S.jdRequirementProfiles.requisitionId, good.req));
    expect(prof?.jobDescriptionId).toBe(good.jd);
    const [run] = await db
      .select()
      .from(S.profileMatchRuns)
      .where(eq(S.profileMatchRuns.requisitionId, good.req));
    expect(run?.status).toBe("queued");

    const [failed] = await db
      .select()
      .from(S.profileMatchRuns)
      .where(eq(S.profileMatchRuns.requisitionId, bad.req));
    expect(failed?.lastError).toBe(pm.PROFILE_EXTRACT_FAILED);

    // Neither is extracted again: one has its profile, the other is marked.
    await pm.backfillRequirementProfiles({ limit: 10, orgId: orgA });
    expect(extractCalls).toBe(2);
  });
});
