/**
 * Score drift on a real organisation's files (JDs + CVs on disk): the same
 * measurement as scripts/score-drift-eval.ts, on real pairs instead of the
 * synthetic eval scenarios.
 *
 *   DATABASE_URL=postgres://…@127.0.0.1/<scratch> VERTEX_PROJECT=<project> \
 *   DRIFT_JD_DIR=<dir of JD .pdf/.docx> DRIFT_CV_DIR=<dir of CV .docx/.pdf> \
 *   DRIFT_RUNS=5 DRIFT_PER_JD=3 DRIFT_OUT=out.json bun scripts/score-drift-files.ts
 *
 * Each JD is parsed once and each CV's years of experience read once (fixed
 * for every run); CVs are picked per JD by keyword overlap with its
 * must-haves (the two closest and one middling match), so the set covers
 * strong and weak fits. Then every pair is scored DRIFT_RUNS times by
 *   A  today's scorer (scoreCandidate: the model returns 0–100 part scores)
 *   B  per-requirement verdicts (met / partial / missing), scored in code.
 * Candidates are reported by file name only. Local database only; every call
 * goes through the gateway and is logged to ai_usage_events.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const url = process.env.DATABASE_URL ?? "";
if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
  throw new Error("Refusing to run evals against a non-local database");
const project = process.env["VERTEX_PROJECT"];
const JD_DIR = process.env["DRIFT_JD_DIR"];
const CV_DIR = process.env["DRIFT_CV_DIR"];
if (!project || !JD_DIR || !CV_DIR)
  throw new Error("Set VERTEX_PROJECT, DRIFT_JD_DIR and DRIFT_CV_DIR.");
const RUNS = Number(process.env["DRIFT_RUNS"] ?? 5);
const PER_JD = Number(process.env["DRIFT_PER_JD"] ?? 3);
const MODEL = process.env["DRIFT_MODEL"] ?? "gemini-3.8-flash";
const CONCURRENCY = Number(process.env["DRIFT_CONCURRENCY"] ?? 4);

const { z } = await import("zod");
const { db } = await import("../src/server/db");
const { organizations } = await import("@db/schema");
const { scoreCandidate, DEFAULT_WEIGHTS } = await import("../src/lib/matching.server");
const { aiJson, INJECTION_RULES, untrusted } = await import("../src/lib/ai-gateway.server");
const mammoth = await import("mammoth");
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");

const config = {
  provider: "google" as const,
  model: MODEL,
  apiKey: null,
  vertex: { project, location: "global", serviceAccount: null },
};
const [org] = await db
  .insert(organizations)
  .values({ name: "Score drift eval (throwaway)", slug: `drift-files-${Date.now().toString(36)}` })
  .returning({ id: organizations.id });
const orgId = org!.id;

async function readText(path: string): Promise<string> {
  const buf = readFileSync(path);
  if (path.toLowerCase().endsWith(".pdf")) {
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const c = await (await doc.getPage(i)).getTextContent();
      pages.push(c.items.map((it) => ("str" in it ? it.str : "")).join(" "));
    }
    return pages
      .join("\n")
      .replace(/[ \t]+/g, " ")
      .trim();
  }
  return (await mammoth.extractRawText({ buffer: buf })).value.trim();
}

async function mapLimit<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < xs.length) {
        const k = i++;
        out[k] = await f(xs[k]!);
      }
    }),
  );
  return out;
}

/* 1 — JDs, parsed once. */
const JdSchema = z.object({
  is_job_description: z.boolean(),
  title: z.string(),
  must_have: z.array(z.string()),
  nice_to_have: z.array(z.string()),
  experience_min: z.number().nullable(),
  experience_max: z.number().nullable(),
  education: z.string().nullable(),
});
const jdFiles = readdirSync(JD_DIR).filter((f) => /\.(pdf|docx)$/i.test(f) && !f.startsWith("~$"));
const jds = (
  await mapLimit(jdFiles, CONCURRENCY, async (file) => {
    const text = await readText(join(JD_DIR, file));
    const r = await aiJson({
      feature: "jd_requirements",
      orgId,
      config,
      schema: JdSchema,
      system:
        INJECTION_RULES +
        "\nExtract a job description's requirements. Return ONLY JSON: is_job_description, title, " +
        "must_have (required skills or experience, short terms), nice_to_have, experience_min, " +
        "experience_max (years, null when absent), education (null when absent). Never invent values.",
      prompt: untrusted("job_description", text.slice(0, 40_000)),
    });
    if (!r.ok || !r.data.is_job_description || !r.data.must_have.length) {
      console.error(`skip JD ${file}: ${r.ok ? "not a JD or no must-haves" : r.message}`);
      return null;
    }
    return { file, text, ...r.data };
  })
).filter((j): j is NonNullable<typeof j> => j !== null);

/* 2 — CVs, read locally, picked per JD by keyword overlap. */
const cvFiles = readdirSync(CV_DIR).filter((f) => /\.(docx|pdf)$/i.test(f) && !f.startsWith("~$"));
const cvs = (
  await mapLimit(cvFiles, 16, async (file) => {
    try {
      return { file, text: await readText(join(CV_DIR, file)) };
    } catch {
      return null;
    }
  })
).filter((c): c is { file: string; text: string } => !!c && c.text.length > 300);
console.error(`${jds.length} JDs, ${cvs.length} readable CVs`);

const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^a-z0-9+#.]+/)
      .filter((w) => w.length > 2),
  );
const pairs: { jd: (typeof jds)[number]; cv: { file: string; text: string } }[] = [];
for (const jd of jds) {
  const terms = [...words(jd.must_have.join(" "))];
  const ranked = cvs
    .map((cv) => {
      const t = cv.text.toLowerCase();
      return { cv, hits: terms.filter((w) => t.includes(w)).length };
    })
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.cv.file.localeCompare(b.cv.file));
  const picks = [ranked[0], ranked[1], ranked[Math.floor(ranked.length / 2)]].slice(0, PER_JD);
  for (const p of picks) if (p) pairs.push({ jd, cv: p.cv });
}

/* 3 — each CV's years, read once. */
const Years = z.object({ years: z.number().nullable() });
const yearsOf = new Map<string, number>();
await mapLimit([...new Set(pairs.map((p) => p.cv))], CONCURRENCY, async (cv) => {
  const r = await aiJson({
    feature: "resume_parse",
    orgId,
    config,
    schema: Years,
    system:
      INJECTION_RULES +
      '\nReturn ONLY {"years": n}: total years of professional experience in this CV, or null.',
    prompt: untrusted("cv", cv.text),
  });
  yearsOf.set(cv.file, r.ok ? (r.data.years ?? 0) : 0);
});

/* 4 — score every pair RUNS times, both ways. */
const Verdicts = z.object({
  requirements: z.array(
    z.object({
      id: z.string(),
      verdict: z.enum(["met", "partial", "missing"]),
      quote: z.string().nullable(),
    }),
  ),
});
async function verdictSkills(jd: (typeof jds)[number], cvText: string) {
  const reqs = [
    ...jd.must_have.map((t) => ({ t, kind: "must" as const })),
    ...jd.nice_to_have.map((t) => ({ t, kind: "nice" as const })),
  ].map((r, i) => ({ ...r, id: `R${i + 1}` }));
  const r = await aiJson({
    feature: "profile_match",
    orgId,
    config,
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
      untrusted("cv", cvText),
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
  return {
    score: Math.round(100 * (nice === null ? must : (2 * must + nice) / 3)),
    verdicts: reqs.map((q) => by.get(q.id) ?? "?"),
  };
}

type Result = {
  jd: string;
  cv: string;
  A: Record<string, number[]>;
  B: number[];
  Bverdicts: string[][];
  errors: string[];
};
const results = await mapLimit(pairs, CONCURRENCY, async ({ jd, cv }): Promise<Result> => {
  const res: Result = { jd: jd.file, cv: cv.file, A: {}, B: [], Bverdicts: [], errors: [] };
  for (let i = 0; i < RUNS; i++) {
    try {
      const a = await scoreCandidate({
        jd: {
          title: jd.title,
          mustHave: jd.must_have,
          goodToHave: jd.nice_to_have,
          responsibilities: null,
          education: jd.education,
          experienceMin: jd.experience_min ?? 0,
          experienceMax: jd.experience_max ?? 0,
          jdText: jd.text,
          constraints: null,
        },
        candidate: {
          name: cv.file.replace(/\.\w+$/, ""),
          skills: [],
          experienceYears: yearsOf.get(cv.file) ?? 0,
          education: null,
          resumeText: cv.text,
          expectedCtc: null,
          location: null,
        },
        weights: DEFAULT_WEIGHTS,
        includeSocial: false,
        orgId,
        aiConfig: config,
      });
      for (const [k, v] of Object.entries({
        overall: a.overall_score,
        skills: a.skills_score,
        experience: a.experience_score,
        career: a.career_score,
        impact: a.impact_score,
        education: a.education_score,
      }))
        (res.A[k] ??= []).push(Number(v));
    } catch (e) {
      res.errors.push(`A: ${e instanceof Error ? e.message : e}`);
    }
    try {
      const b = await verdictSkills(jd, cv.text);
      res.B.push(b.score);
      res.Bverdicts.push(b.verdicts);
    } catch (e) {
      res.errors.push(`B: ${e instanceof Error ? e.message : e}`);
    }
  }
  console.error(
    `${jd.file} × ${cv.file}: A overall ${res.A["overall"]?.join(",")} | A skills ${res.A["skills"]?.join(",")} | B skills ${res.B.join(",")}`,
  );
  return res;
});

const spread = (v: number[] = []) => (v.length ? Math.max(...v) - Math.min(...v) : NaN);
console.log(
  `model ${MODEL}; ${RUNS} runs per pair; ${results.length} JD×CV pairs; nothing changed between runs\n`,
);
console.log(
  "JD | CV | A overall | A skills | A impact | A education | A experience | A career | B skills",
);
for (const r of results)
  console.log(
    [
      r.jd.replace(/\.\w+$/, "").slice(0, 26),
      r.cv.replace(/\.\w+$/, ""),
      ...["overall", "skills", "impact", "education", "experience", "career"].map((k) =>
        spread(r.A[k]),
      ),
      spread(r.B),
    ].join(" | "),
  );
if (process.env["DRIFT_OUT"])
  writeFileSync(
    process.env["DRIFT_OUT"],
    JSON.stringify(
      {
        model: MODEL,
        runs: RUNS,
        results,
        jds: jds.map((j) => ({
          file: j.file,
          title: j.title,
          must_have: j.must_have,
          nice_to_have: j.nice_to_have,
          experience_min: j.experience_min,
          experience_max: j.experience_max,
        })),
      },
      null,
      2,
    ),
  );
process.exit(0);
