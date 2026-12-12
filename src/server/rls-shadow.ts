/**
 * Row-level security shadow detector (docs/security/rls-design.md, M2).
 *
 * With `RLS_SHADOW=<file>` set, every statement the tenant `db` issues with no
 * organisation in scope that touches an org-scoped table is recorded with the
 * first application call site when the stack still shows one (drizzle runs
 * queries asynchronously, so it often does not) and a short form of the SQL to
 * search for. Under enforced RLS those statements would see
 * nothing (or be refused), so each site must move into `withOrg` or onto
 * `systemDb` before M3. Off (and free) when the variable is unset.
 *
 * Output: one JSON line per distinct (site, operation, tables), appended the
 * first time it is seen.
 */
import { appendFileSync } from "node:fs";

import { RLS_TABLES } from "./rls-tables";

const out = process.env["RLS_SHADOW"];
const seen = new Set<string>();

const IGNORE = /org-scoped-client|rls-shadow|\/server\/db\.ts|node_modules|node:/;

function callSite(): string {
  const lines = (new Error().stack ?? "").split("\n").slice(1);
  const app = lines.find((l) => /\/src\//.test(l) && !IGNORE.test(l));
  const any = app ?? lines.find((l) => !IGNORE.test(l)) ?? "unknown";
  return any
    .trim()
    .replace(/^at\s+/, "")
    .replace(/^.*?\((.*)\)$/, "$1")
    .replace(/^.*?\/(src|scripts)\//, "$1/");
}

/** Org-scoped tables a drizzle statement names (drizzle double-quotes identifiers). */
function tenantTables(query: string): string[] {
  const found = new Set<string>();
  for (const m of query.matchAll(/"([a-z_0-9]+)"/g)) if (RLS_TABLES.has(m[1]!)) found.add(m[1]!);
  return [...found].sort();
}

export const rlsShadowOn = Boolean(out);

/** Record one statement issued with no organisation in scope. */
export function recordUnscoped(query: string): void {
  if (!out) return;
  const tables = tenantTables(query);
  if (!tables.length) return;
  const op = query.trimStart().split(/\s/, 1)[0]!.toLowerCase();
  const site = callSite();
  const sql = query.replace(/\s+/g, " ").replace(/\$\d+/g, "?").slice(0, 160);
  const key = `${site}|${sql}`;
  if (seen.has(key)) return;
  seen.add(key);
  appendFileSync(out, JSON.stringify({ op, tables, site, sql }) + "\n");
}
