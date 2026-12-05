/**
 * Thesaurus recall gate (docs/org-glossary-plan.md §9). Measures one
 * organisation and fails (exit 1) when search, matching recall, cost or noise
 * fall short of its baseline. No AI calls.
 *
 *   ORG_NAME="…" bun --env-file=.env.local scripts/thesaurus-recall.ts           # check
 *   ORG_NAME="…" bun --env-file=.env.local scripts/thesaurus-recall.ts --update  # accept current as baseline
 *
 * The baseline (terms and counts only) lives outside the repository:
 * RECALL_BASELINE_DIR, default ~/.ats-recall/<organisation>.json. A first run
 * with no baseline writes one and passes.
 */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";

import { organizations } from "@db/schema";
import { db } from "../src/server/db";
import {
  compareRecall,
  measureRecall,
  type RecallBaseline,
} from "../src/server/thesaurus/recall.server";

/** Used when an organisation has no baseline yet; edit the baseline file to change. */
const DEFAULT_PAIRS: [string, string][] = [
  ["Microsoft Office", "MS Office"],
  ["Amazon Web Services", "AWS"],
  ["JavaScript", "JS"],
  ["Kubernetes", "K8s"],
  ["Power BI", "PowerBI"],
  ["Machine Learning", "ML"],
  ["Project Management Professional", "PMP"],
];

const name = process.env["ORG_NAME"];
if (!name) throw new Error("Set ORG_NAME");
const [org] = await db.select().from(organizations).where(eq(organizations.name, name));
if (!org) throw new Error("Organisation not found");
const dir = process.env["RECALL_BASELINE_DIR"] ?? join(homedir(), ".ats-recall");
const file = join(dir, `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`);
const stored = Bun.file(file);
const base: RecallBaseline | null = (await stored.exists()) ? await stored.json() : null;
const terms =
  base?.terms ??
  (process.env["RECALL_TERMS"] ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
const pairs = base?.pairs ?? DEFAULT_PAIRS;

const now = await measureRecall(org.id, terms, pairs);
for (const s of now.searches) console.log(`${s.term}: search ${s.search} · matching ${s.matching}`);
for (const p of now.pairs) console.log(`${p.a} / ${p.b}: overlap ${p.overlap}%`);
const m = now.matching;
console.log(
  `matching: ${m.found} of ${m.good} good CVs sent for review, ${m.queue} reviews · noise ${now.noise}`,
);

if (!base || process.argv.includes("--update")) {
  mkdirSync(dir, { recursive: true });
  await Bun.write(
    file,
    JSON.stringify({ terms, pairs, report: now } satisfies RecallBaseline, null, 2),
  );
  console.log(`Baseline written: ${file}`);
  process.exit(0);
}
const fail = compareRecall(base.report, now);
if (fail.length) {
  console.error(`RECALL GATE FAILED (${fail.length})`);
  for (const f of fail) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log("Recall gate passed.");
process.exit(0);
