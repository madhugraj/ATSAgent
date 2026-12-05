/**
 * One-time thesaurus build for an organisation (docs/org-glossary-plan.md §6):
 * abbreviation pairs from every CV and requisition, the concepts each
 * requirement names, translations for the pool's languages. Idempotent.
 *
 *   ORG_NAME="…" bun --env-file=.env.local scripts/thesaurus-build.ts
 *
 * Reports counts only, then runs the recall gate (scripts/thesaurus-recall.ts);
 * a failed gate exits 1.
 */
import { eq } from "drizzle-orm";

import { organizations } from "@db/schema";
import { db } from "../src/server/db";
import { buildThesaurus } from "../src/server/thesaurus/thesaurus.server";

const name = process.env["ORG_NAME"];
if (!name) throw new Error("Set ORG_NAME");
const [org] = await db.select().from(organizations).where(eq(organizations.name, name));
if (!org) throw new Error("Organisation not found");
const t0 = Date.now();
const out = await buildThesaurus(org.id);
console.log(JSON.stringify({ ...out, seconds: Math.round((Date.now() - t0) / 1000) }));
const gate = Bun.spawnSync(["bun", "scripts/thesaurus-recall.ts"], {
  env: process.env,
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(gate.exitCode ?? 1);
