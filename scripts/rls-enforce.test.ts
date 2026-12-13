/**
 * Row-level security policies (drizzle/rls/enforce.sql) isolate tenants when
 * the app connects as atsiq_app. Runs only when RLS_APP_URL is set:
 *
 *   createdb atsagent_rls_enf_test; DATABASE_URL=…/atsagent_rls_enf_test bun scripts/migrate-pg.mjs
 *   psql …/atsagent_rls_enf_test -f drizzle/rls/enforce.sql
 *   psql … -c "alter role atsiq_app login password '<local>'"
 *   DATABASE_URL=<owner url> RLS_APP_URL=postgres://atsiq_app:<local>@…/atsagent_rls_enf_test \
 *     bun --env-file=.env.local test scripts/rls-enforce.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, sql as dsql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "@db/schema";
import { candidates, organizations, orgPoolShares, thesaurusConcepts } from "@db/schema";
import { orgScopedClient } from "../src/server/org-scoped-client";
import { withOrg, withSystem } from "../src/server/org-scope";

const APP_URL = process.env["RLS_APP_URL"];
const run = APP_URL ? describe : describe.skip;

run("row-level security as atsiq_app", () => {
  const ownerSql = postgres(process.env["DATABASE_URL"]!, { max: 2 });
  const owner = drizzle(ownerSql, { schema });
  const appSql = postgres(APP_URL ?? "", { max: 4 });
  // System scope runs on the owner pool here (superuser bypasses RLS).
  const app = drizzle(orgScopedClient(appSql, ownerSql), { schema });
  const stamp = Date.now();
  let A = "";
  let B = "";
  let candB = "";

  beforeAll(async () => {
    const [a] = await owner
      .insert(organizations)
      .values({ name: "RLS A", slug: `rls-a-${stamp}` } as never)
      .returning({ id: organizations.id });
    const [b] = await owner
      .insert(organizations)
      .values({ name: "RLS B", slug: `rls-b-${stamp}` } as never)
      .returning({ id: organizations.id });
    A = a!.id;
    B = b!.id;
    await owner.insert(candidates).values([
      { orgId: A, fullName: "Alice A", email: `a-${stamp}@rls.test` },
      { orgId: A, fullName: "Aaron A", email: `a2-${stamp}@rls.test` },
    ] as never);
    const [cb] = await owner
      .insert(candidates)
      .values({ orgId: B, fullName: "Bob B", email: `b-${stamp}@rls.test` } as never)
      .returning({ id: candidates.id });
    candB = cb!.id;
    await owner.insert(thesaurusConcepts).values([
      { orgId: null, label: `platform-${stamp}` },
      { orgId: B, label: `b-only-${stamp}` },
    ] as never);
  });

  afterAll(async () => {
    await owner
      .delete(organizations)
      .where(eq(organizations.id, A))
      .catch(() => undefined);
    await owner
      .delete(organizations)
      .where(eq(organizations.id, B))
      .catch(() => undefined);
    await ownerSql.end();
    await appSql.end();
  });

  test("sees only its own organisation's rows", async () => {
    const seen = await withOrg(A, () =>
      app
        .select({ org: candidates.orgId })
        .from(candidates)
        .where(dsql`email like ${`%-${stamp}@rls.test`}`),
    );
    expect(seen).toHaveLength(2);
    expect(seen.every((r) => r.org === A)).toBe(true);
  });

  test("a query with no org predicate still cannot reach another org", async () => {
    const byId = await withOrg(A, () =>
      app.select().from(candidates).where(eq(candidates.id, candB)),
    );
    expect(byId).toHaveLength(0);
  });

  test("no org in scope sees nothing", async () => {
    const rows = await app
      .select()
      .from(candidates)
      .where(dsql`email like ${`%-${stamp}@rls.test`}`);
    expect(rows).toHaveLength(0);
  });

  test("cannot write into, update or delete another org", async () => {
    await expect(
      withOrg(A, async () => {
        await app
          .insert(candidates)
          .values({ orgId: B, fullName: "x", email: `x-${stamp}@rls.test` } as never);
      }),
    ).rejects.toMatchObject({ cause: { message: expect.stringMatching(/row-level security/) } });
    const updated = await withOrg(A, () =>
      app
        .update(candidates)
        .set({ fullName: "hacked" })
        .where(eq(candidates.id, candB))
        .returning(),
    );
    expect(updated).toHaveLength(0);
    const deleted = await withOrg(A, () =>
      app.delete(candidates).where(eq(candidates.id, candB)).returning(),
    );
    expect(deleted).toHaveLength(0);
    // Moving an own row into another org is refused too.
    await expect(
      withOrg(A, async () => {
        await app
          .update(candidates)
          .set({ orgId: B })
          .where(dsql`email = ${`a-${stamp}@rls.test`}`);
      }),
    ).rejects.toMatchObject({ cause: { message: expect.stringMatching(/row-level security/) } });
  });

  test("platform vocabulary is readable by every org, another org's is not", async () => {
    const labels = await withOrg(A, () =>
      app
        .select({ label: thesaurusConcepts.label })
        .from(thesaurusConcepts)
        .where(dsql`label like ${`%-${stamp}`}`),
    );
    expect(labels.map((l) => l.label)).toEqual([`platform-${stamp}`]);
  });

  test("a pool share is visible to both partners only", async () => {
    await withOrg(A, () =>
      app.insert(orgPoolShares).values({ ownerOrg: A, partnerOrg: B } as never),
    );
    const forB = await withOrg(B, () =>
      app.select().from(orgPoolShares).where(eq(orgPoolShares.ownerOrg, A)),
    );
    expect(forB).toHaveLength(1);
    const outsider = "33333333-3333-4333-8333-333333333333";
    const forOther = await withOrg(outsider, () =>
      app.select().from(orgPoolShares).where(eq(orgPoolShares.ownerOrg, A)),
    );
    expect(forOther).toHaveLength(0);
  });

  test("system scope reaches every organisation; a nested org scope narrows again", async () => {
    const like = dsql`email like ${`%-${stamp}@rls.test`}`;
    const all = await withSystem(() =>
      app.select({ org: candidates.orgId }).from(candidates).where(like),
    );
    expect(new Set(all.map((r) => r.org))).toEqual(new Set([A, B]));
    const nested = await withSystem(() =>
      withOrg(B, () => app.select({ org: candidates.orgId }).from(candidates).where(like)),
    );
    expect(nested.map((r) => r.org)).toEqual([B]);
    const tx = await withSystem(() =>
      app.transaction((t) => t.select({ org: candidates.orgId }).from(candidates).where(like)),
    );
    expect(tx).toHaveLength(3);
  });
});
