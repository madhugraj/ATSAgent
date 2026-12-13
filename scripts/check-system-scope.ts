/**
 * System scope bypasses row-level security, so its call sites are an
 * allow-list (docs/security/rls-design.md §2b). CI fails when `withSystem(`
 * appears in a new file or more often than listed, or `systemDb` is used
 * outside the database module. Removing call sites never fails; lower the
 * count here when you do.
 *
 *   bun scripts/check-system-scope.ts
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** file → maximum `withSystem(` calls. Keep in step with rls-design.md §2b. */
const WITH_SYSTEM: Record<string, number> = {
  "src/server.ts": 2, // /api/public, /api/auth; hosted agent API
  "src/lib/auth.middleware.ts": 2, // activeOrgOf; requirePlatformAdmin
  "src/server/link-scope.ts": 1, // token → organisation lookup
  "src/lib/org.functions.ts": 3, // invitation lookup, claimInvite, createOrganization
  "src/lib/pool-list.server.ts": 2, // shared-pool reads
  "src/lib/queries.functions.ts": 2, // shared-pool reads
  "src/server/agents/runtime.server.ts": 1, // release this process's runs on shutdown
  "src/server/voice/worker.ts": 1, // claims due calls across organisations
};
const SYSTEM_DB = new Set(["src/server/db.ts", "src/server/rls-shadow.ts"]);
const DEFINES = "src/server/org-scope.ts";

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) yield p;
  }
}

const problems: string[] = [];
for (const f of files("src")) {
  if (f === DEFINES) continue;
  const text = readFileSync(f, "utf8");
  const n = text.match(/\bwithSystem\(/g)?.length ?? 0;
  if (n > (WITH_SYSTEM[f] ?? 0))
    problems.push(`${f}: ${n} withSystem( call(s), allowed ${WITH_SYSTEM[f] ?? 0}`);
  if (/\bsystemDb\b/.test(text) && !SYSTEM_DB.has(f)) problems.push(`${f}: uses systemDb`);
}

if (problems.length) {
  console.error("System scope outside the allow-list (docs/security/rls-design.md §2b):");
  for (const p of problems) console.error(`  ${p}`);
  console.error("Prefer withOrg(row.orgId). If the work is truly cross-organisation, add it to");
  console.error("§2b and to scripts/check-system-scope.ts in the same change, for review.");
  process.exit(1);
}
console.log("System scope call sites match the allow-list.");
