/**
 * Row-level security M1: the org scope reaches Postgres as a
 * transaction-local `app.org_id`, never leaks across pooled connections,
 * and costs little. Read-only; needs a migrated database:
 *
 *   DATABASE_URL=postgres://…/atsagent_test bun --env-file=.env.local test scripts/org-scope.test.ts
 */
import { describe, expect, test } from "bun:test";
import { sql as dsql } from "drizzle-orm";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "@db/schema";
import { organizations } from "@db/schema";
import { orgScopedClient } from "../src/server/org-scoped-client";
import { withOrg } from "../src/server/org-scope";

// Same wiring as src/server/db.ts, on its own pool (other suites mock that module).
const db = drizzle(orgScopedClient(postgres(process.env["DATABASE_URL"]!, { max: 10 })), {
  schema,
});

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

async function setting(): Promise<string> {
  const rows = await db.execute<{ v: string | null }>(
    dsql`select current_setting('app.org_id', true) as v`,
  );
  return rows[0]?.v ?? "";
}

describe("org scope", () => {
  test("no org in scope sets nothing", async () => {
    expect(await setting()).toBe("");
  });

  test("withOrg sets app.org_id for raw and builder queries", async () => {
    await withOrg(A, async () => {
      expect(await setting()).toBe(A);
      // Builder path (drizzle uses .values()).
      const rows = await db
        .select({ v: dsql<string>`current_setting('app.org_id', true)` })
        .from(organizations)
        .limit(1);
      expect(rows.every((r) => r.v === A)).toBe(true);
      const [one] = await db
        .select({ v: dsql<string>`current_setting('app.org_id', true)` })
        .from(dsql`(select 1) t`);
      expect(one?.v).toBe(A);
    });
  });

  test("transactions carry the org", async () => {
    await withOrg(B, () =>
      db.transaction(async (tx) => {
        const rows = await tx.execute<{ v: string }>(
          dsql`select current_setting('app.org_id', true) as v`,
        );
        expect(rows[0]?.v).toBe(B);
      }),
    );
  });

  test("concurrent orgs stay apart and nothing leaks to the pool", async () => {
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) => {
        const org = i % 2 ? A : B;
        return withOrg(org, async () => ({ org, seen: await setting() }));
      }),
    );
    for (const r of results) expect(r.seen).toBe(r.org);
    const after = await Promise.all(Array.from({ length: 20 }, () => setting()));
    expect(after.every((v) => v === "")).toBe(true);
  });

  test("a failing statement rethrows and leaves no open transaction", async () => {
    await withOrg(A, async () => {
      await expect(Promise.resolve(db.execute(dsql`select 1/0`))).rejects.toThrow();
      expect(await setting()).toBe(A);
    });
    const states = await Promise.all(
      Array.from({ length: 20 }, () =>
        db.execute<{ s: string }>(dsql`select now() = statement_timestamp() as s`),
      ),
    );
    // Outside a transaction now() equals statement_timestamp(); inside a leftover one it would not.
    expect(states.every((r) => String(r[0]?.s) === "true")).toBe(true);
  });

  test("rejects a malformed org id", () => {
    expect(() => withOrg("1; drop table users", () => 1)).toThrow();
  });

  test("overhead per statement", async () => {
    const N = 300;
    const q = () => db.select({ id: organizations.id }).from(organizations).limit(1);
    for (let i = 0; i < 20; i++) await q();
    let t = performance.now();
    for (let i = 0; i < N; i++) await q();
    const plain = (performance.now() - t) / N;
    t = performance.now();
    await withOrg(A, async () => {
      for (let i = 0; i < N; i++) await q();
    });
    const scoped = (performance.now() - t) / N;
    console.log(
      `per-statement: unscoped ${plain.toFixed(3)} ms, scoped ${scoped.toFixed(3)} ms, +${(scoped - plain).toFixed(3)} ms`,
    );
    expect(scoped).toBeLessThan(plain + 5);
  });
});

test("a lazy query returned from withOrg still runs inside the scope", async () => {
  const rows = await withOrg(A, () =>
    db.execute<{ v: string }>(dsql`select current_setting('app.org_id', true) as v`),
  );
  expect(rows[0]?.v).toBe(A);
});
