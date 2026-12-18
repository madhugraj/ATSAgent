/**
 * Score drift: how much does a candidate's score move when the same JD and
 * CV are scored again, with nothing changed? (Recruiter tests TC-4, TC-31,
 * NEW-R6.) Compares two ways of producing the skills part:
 *
 *   A  today's pipeline scorer (scoreCandidate): the model returns
 *      skills_score, impact_score, education_score … as free 0–100 numbers.
 *   B  per-requirement verdicts: the model only says met / partial / missing
 *      for each must-have and nice-to-have, with a quote; code turns the
 *      verdicts into the number (met 1, partial 0.5, missing 0; must-haves
 *      count twice) — the Shortlists ranker's scoreFromVerdicts approach.
 *
 *   DATABASE_URL=postgres://…@127.0.0.1/<scratch> VERTEX_PROJECT=<project> \
 *   DRIFT_RUNS=6 bun scripts/score-drift-eval.ts
 *
 * Local database only (a throwaway organisation); every call goes through the
 * gateway and is logged to ai_usage_events. Prints a table and writes JSON to
 * DRIFT_OUT when set.
 */
import { writeFileSync } from "node:fs";

const url = process.env.DATABASE_URL ?? "";
if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
  throw new Error("Refusing to run evals against a non-local database");
const project = process.env["VERTEX_PROJECT"];
if (!project) throw new Error("Set VERTEX_PROJECT (Google Cloud project with Vertex AI).");
const RUNS = Number(process.env["DRIFT_RUNS"] ?? 6);
const MODEL = process.env["DRIFT_MODEL"] ?? "gemini-3.8-flash";

const { z } = await import("zod");
const { db } = await import("../src/server/db");
const { organizations } = await import("@db/schema");
const { scoreCandidate, DEFAULT_WEIGHTS } = await import("../src/lib/matching.server");
const { aiJson, INJECTION_RULES, untrusted } = await import("../src/lib/ai-gateway.server");
const { matchingScenarios } = await import("./evals/matching-scenarios");

const aiConfig = {
  provider: "google" as const,
  model: MODEL,
  apiKey: null,
  vertex: { project, location: "global", serviceAccount: null },
};

const [org] = await db
  .insert(organizations)
  .values({ name: "Score drift eval (throwaway)", slug: `drift-eval-${Date.now().toString(36)}` })
  .returning({ id: organizations.id });

const picks = [
  "in-band candidate whose ask breaks",
  "3-year developer reads as underqualified",
  "AI-focused career against a backend JD",
  "listed skills without evidence",
];
const scenarios = matchingScenarios().filter((s) => picks.some((p) => s.name.includes(p)));

const Verdicts = z.object({
  requirements: z.array(
    z.object({
      id: z.string(),
      verdict: z.enum(["met", "partial", "missing"]),
      quote: z.string().nullable(),
    }),
  ),
});

async function verdictSkills(s: (typeof scenarios)[number]) {
  const reqs = [
    ...s.jd.mustHave.map((t) => ({ t, kind: "must" as const })),
    ...(s.jd.goodToHave ?? []).map((t) => ({ t, kind: "nice" as const })),
  ].map((r, i) => ({ ...r, id: `R${i + 1}` }));
  const r = await aiJson({
    feature: "profile_match",
    orgId: org!.id,
    config: aiConfig,
    schema: Verdicts,
    system:
      INJECTION_RULES +
      "\nYou check a CV against a job's requirements, one requirement at a time. " +
      "For each requirement id answer met (the CV shows it was used in real work), partial " +
      "(related or shallow evidence), or missing (no evidence; a skill only listed, never " +
      "demonstrated, is missing). Judge semantic equivalence (EKS evidences Kubernetes). " +
      "Quote the CV line you relied on, or null. Return " +
      '{"requirements":[{"id":"R1","verdict":"met","quote":"…"}]} and nothing else.',
    prompt:
      `Requirements:\n${reqs.map((q) => `${q.id} (${q.kind}): ${q.t}`).join("\n")}\n\n` +
      untrusted("cv", s.candidate.resumeText),
  });
  if (!r.ok) throw new Error(r.message);
  const val = (v: string) => (v === "met" ? 1 : v === "partial" ? 0.5 : 0);
  const by = new Map(r.data.requirements.map((x) => [x.id, x.verdict]));
  const avg = (k: "must" | "nice") => {
    const xs = reqs.filter((q) => q.kind === k);
    return xs.length
      ? xs.reduce((a, q) => a + val(by.get(q.id) ?? "missing"), 0) / xs.length
      : null;
  };
  const must = avg("must") ?? 0;
  const nice = avg("nice");
  const score = Math.round(100 * (nice === null ? must : (2 * must + nice) / 3));
  return { score, verdicts: reqs.map((q) => `${q.id}:${by.get(q.id) ?? "?"}`).join(" ") };
}

type Row = { scenario: string; method: string; part: string; values: number[] };
const rows: Row[] = [];
const verdictLog: Record<string, string[]> = {};

for (const s of scenarios) {
  const label = s.candidate.name;
  const a: Record<string, number[]> = {};
  const b: number[] = [];
  verdictLog[label] = [];
  for (let i = 0; i < RUNS; i++) {
    const res = await scoreCandidate({
      jd: {
        title: s.jd.title,
        mustHave: s.jd.mustHave,
        goodToHave: s.jd.goodToHave ?? [],
        responsibilities: null,
        education: s.jd.education ?? null,
        experienceMin: s.jd.experienceMin,
        experienceMax: s.jd.experienceMax,
        jdText: s.jd.jdText,
        constraints: s.jd.constraints ?? null,
      },
      candidate: {
        name: s.candidate.name,
        skills: s.candidate.skills,
        experienceYears: s.candidate.experienceYears,
        education: s.candidate.education ?? null,
        resumeText: s.candidate.resumeText,
        expectedCtc: s.candidate.expectedCtc ?? null,
        location: s.candidate.location ?? null,
      },
      weights: (s.weights ?? DEFAULT_WEIGHTS) as typeof DEFAULT_WEIGHTS,
      customDimensions: s.customDimensions,
      includeSocial: false,
      orgId: org!.id,
      aiConfig,
    });
    for (const [k, v] of Object.entries({
      overall: res.overall_score,
      skills: res.skills_score,
      experience: res.experience_score,
      career: res.career_score,
      impact: res.impact_score,
      education: res.education_score,
    }))
      (a[k] ??= []).push(Number(v));
    const v = await verdictSkills(s);
    b.push(v.score);
    verdictLog[label]!.push(v.verdicts);
    console.error(
      `${label} run ${i + 1}/${RUNS}: A overall ${res.overall_score} skills ${res.skills_score} | B skills ${v.score}`,
    );
  }
  for (const [k, vs] of Object.entries(a))
    rows.push({ scenario: label, method: "A", part: k, values: vs });
  rows.push({ scenario: label, method: "B", part: "skills", values: b });
}

const spread = (v: number[]) => Math.max(...v) - Math.min(...v);
const sd = (v: number[]) => {
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
};
console.log(`model ${MODEL}, ${RUNS} runs per candidate, same JD and CV every run\n`);
console.log("candidate            | method | part       | spread | sd   | values");
for (const r of rows)
  console.log(
    `${r.scenario.padEnd(20)} | ${r.method.padEnd(6)} | ${r.part.padEnd(10)} | ${String(spread(r.values)).padStart(6)} | ${sd(r.values).toFixed(1).padStart(4)} | ${r.values.join(" ")}`,
  );
if (process.env["DRIFT_OUT"])
  writeFileSync(
    process.env["DRIFT_OUT"],
    JSON.stringify({ model: MODEL, runs: RUNS, rows, verdictLog }, null, 2),
  );
process.exit(0);
