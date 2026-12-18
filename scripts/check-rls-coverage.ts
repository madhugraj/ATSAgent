/**
 * Fails when a tenant table in the migrated database lacks row-level security
 * or its tenant_isolation policy (docs/security/rls-design.md). Run in CI
 * after migrations: a new org_id table needs a migration that enables RLS
 * and creates its policy (copy its block from drizzle/rls/policies.sql).
 *
 *   DATABASE_URL=... bun scripts/check-rls-coverage.ts
 */
import postgres from "postgres";

import { RLS_TABLES } from "../src/server/rls-tables";

const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
const want = [...RLS_TABLES, "org_pool_shares"];
const rows = await sql<{ name: string; rls: boolean; policy: boolean }[]>`
  select c.relname as name, c.relrowsecurity as rls,
    exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'tenant_isolation') as policy
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and c.relname = any(${want})`;
await sql.end();

const found = new Map(rows.map((r) => [r.name, r]));
const missing = want.filter((t) => !found.get(t)?.rls || !found.get(t)?.policy);
if (missing.length) {
  console.error(`Tenant tables without row-level security: ${missing.join(", ")}`);
  console.error(
    "Add a migration enabling RLS + tenant_isolation (blocks in drizzle/rls/policies.sql).",
  );
  process.exit(1);
}
console.log(`RLS on for all ${want.length} tenant tables.`);
