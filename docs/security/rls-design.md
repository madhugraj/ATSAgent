# Row-level security (RLS) — M0 design

Status: **design, awaiting sign-off** (no code until verdict). Part of the SOC 2
programme (CC6.1 logical access, C1.1 confidentiality).

## Problem

Tenant isolation is enforced only in application code: `requireOrg` /
`requireRole` plus an `eq(table.orgId, context.orgId)` predicate on every
query (AGENTS.md). One missed predicate in any of ~250 modules that import
`db` leaks another organisation's data. The app connects as the database
**owner** (CNPG `bootstrap.initdb.owner`), so even if policies existed, owners
bypass RLS by default.

Goal: a missed predicate **fails closed** (returns no rows / rejects the
write) instead of leaking — defence in depth, the app predicates stay.

## Facts from the survey (main @ 4284c0cb)

- One client: `src/server/db.ts`, postgres-js pool `max: 10`, drizzle on top.
- 158 tables; **140 carry `org_id`**, 18 do not (users, sessions,
  organizations, platform_admins, rate_limit_hits, catalogue/heartbeat/
  agent-definition/global-vocabulary tables, org_pool_shares, slo_alerts).
- Non-request code paths touch tenant data: agent runtime/orchestrator tick,
  insights runner, archive import, SLO, thesaurus, voice worker, migrations.
- Platform-admin functions legitimately read across orgs.
- Public endpoints (candidate links, feeds, webhooks) resolve the org from a
  token, not a session.

## Design

### 1. Roles

| Role             | Login           | RLS                                  | Used by                                       |
| ---------------- | --------------- | ------------------------------------ | --------------------------------------------- |
| `atsiq_owner`    | migrations only | owner (DDL)                          | `scripts/migrate-pg.mjs`                      |
| `atsiq_app`      | app pods        | **subject to RLS**, DML only, no DDL | `DATABASE_URL`                                |
| `atsiq_system`   | workers         | `BYPASSRLS`, DML only                | `DATABASE_URL_SYSTEM` (ticks, platform admin) |
| `atsiq_readonly` | support         | subject to RLS, SELECT only          | break-glass, pgaudit-logged                   |

The app never runs as owner again. This also closes gap #3 (shared superuser
credential) from the SOC 2 gap list.

### 2. Org context per transaction

Policies read a transaction-local setting:

```sql
current_setting('app.org_id', true)::uuid
```

`set_config('app.org_id', $1, true)` (`is_local = true`) is only valid inside a
transaction and resets at commit, so a pooled connection can never carry one
tenant's id into the next request.

**Wiring (AsyncLocalStorage):**

- `requireOrg` / `requireRole` / `requirePanel` run the handler inside
  `withOrg(orgId, fn)`.
- `withOrg` stores `orgId` in an `AsyncLocalStorage`. It does **not** hold a
  transaction for the whole request (AI calls run 10–60 s; holding one of 10
  pooled connections that long would exhaust the pool).
- `db` becomes a thin proxy: each top-level statement or `db.transaction(...)`
  issued while an org is in scope is wrapped in
  `BEGIN; SELECT set_config('app.org_id', $org, true); <stmt>; COMMIT`.
  Existing `db.transaction` callbacks get the `set_config` as their first
  statement. Cost: one extra round trip per statement — to be measured
  against the perf baseline (`docs/perf-evidence.md`) before rollout.
- Outside any `withOrg` scope the setting is empty, so `atsiq_app` sees **no
  tenant rows**. Code that must work cross-org (workers, platform admin,
  public token endpoints before the org is resolved) uses an explicit
  `systemDb` bound to `atsiq_system`, imported only from an allow-listed set
  of files enforced by a lint/CI check.

Known public token lookups (resolve via `systemDb` before any org is known): `document_upload_links.token_hash` on `/documents/<token>` (#253), plus the existing candidate-link, feed and webhook tokens — the M2 shadow run enumerates the rest.

Public token endpoints: resolve the token with `systemDb` (token tables only),
then continue inside `withOrg(resolvedOrgId, …)`.

Agent runs: the run's human principal already carries an `orgId`; the runtime
wraps each run in `withOrg(run.orgId, …)` so agent tools stay RLS-bound. Only
the scheduler loop (picking due runs across orgs) uses `systemDb`.

### 2b. System scope allow-list (M2b, as built)

`withSystem(fn)` (src/server/org-scope.ts) routes the app's `db` to the
RLS-bypassing pool for the call chain; the innermost scope wins, so tenant
middleware inside it narrows back to `withOrg`. Statements with neither scope
see no tenant rows once policies are enforced. The only call sites:

| Where                                                                                                   | Why                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `server.ts`: `/api/public/*`, `/api/auth/*`                                                             | cron-driven workers (agent tick, outbox, CV processing, syncs), OAuth callbacks, sign-in — no organisation known yet                                         |
| `server.ts`: `/api/agents/*`, `/api/mcp`, `/api/workflows/*`                                            | hosted API: the key names the organisation                                                                                                                   |
| `requirePlatformAdmin`                                                                                  | platform administration is cross-organisation                                                                                                                |
| `activeOrgOf`                                                                                           | memberships are looked up by user before an org is known                                                                                                     |
| `link-scope.ts` `linkOrg` (M4)                                                                          | resolves a public link token (or careers-page requisition id) to its organisation; the handler then runs in `withOrg` (`linkScope` middleware, 28 functions) |
| `claimInvite`, `createOrganization`, the invitation lookup in `myOrg`                                   | joining or creating another organisation                                                                                                                     |
| shared-pool reads (`pool-list.server.ts`, `queries.functions.ts`)                                       | consortium shares; the share's scope stays enforced in the app                                                                                               |
| cron routes not yet narrowed (CV processing, distribution, syncs, screening prep, board polling, inbox) | inside `/api/public`; agent runs and the email outbox already run each item in `withOrg(row.orgId)` (M4)                                                     |
| `releaseDrivenRuns` (agent runtime shutdown)                                                            | hands this process's in-flight runs (several organisations) back to the queue on SIGTERM                                                                     |
| voice worker process                                                                                    | claims due calls across organisations                                                                                                                        |

Sign-in-only functions (organisation, collaboration, notifications, catalogue,
ontology, ROI) use `requireIdentityInOrg`: scoped to the caller's own
organisation when they have one, no scope otherwise.

M4 (as built): public link functions run in the link's organisation; each
agent run and each outbox email runs in `withOrg(row.orgId)`;
`scripts/check-system-scope.ts` (CI) fails when `withSystem(` appears outside
this table or `systemDb` outside `db.ts`. Follow-up: narrow the remaining
cron loops the same way.

### 3. Policies

For each of the 140 `org_id` tables, generated by a script so new tables
cannot be missed:

```sql
ALTER TABLE x ENABLE ROW LEVEL SECURITY;
ALTER TABLE x FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON x
  USING      (org_id = current_setting('app.org_id', true)::uuid)
  WITH CHECK (org_id = current_setting('app.org_id', true)::uuid);
```

Special cases (to be confirmed table by table in M1):

- `org_members`, `user_roles`: also need a lookup by `user_id` before an org
  is known (`activeOrgOf`) → run via `systemDb` in `auth.middleware.ts` only.
- `org_pool_shares` (cross-org sharing): policy allows `owner_org_id` or
  `shared_with_org_id`.
- The 18 non-org tables get no tenant policy; `users`/`sessions` are
  reachable only through auth code.

CI check (`scripts/rls-coverage.test.ts`): every table in `drizzle/schema.ts`
with an `org_id` column has RLS enabled + forced + a policy in the live test
DB; fails the build otherwise.

### 4. Rollout (milestones, each its own PR)

|                | Scope                                                                                                                                                                                                                                                                                                                                                                     | Fail-closed? |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| **M0**         | This document                                                                                                                                                                                                                                                                                                                                                             | —            |
| M1             | Roles + `systemDb` + ALS `withOrg` wiring + proxy; `app.org_id` set but no policies yet. Perf measured.                                                                                                                                                                                                                                                                   | no           |
| M2a (done)     | Policy generator (`bun run rls:gen`), CI isolation test as `atsiq_app`, `RLS_SHADOW` unscoped-statement detector.                                                                                                                                                                                                                                                         | no           |
| M2b            | Move entry points outside tenant middleware (auth, OAuth callbacks, public tokens, agent runtime, voice worker, ticks) to `withOrg` / `systemDb`; shadow run on test.                                                                                                                                                                                                     | test only    |
| M3 (code done) | Migration 0139 enables RLS on all 143 tables + `org_pool_shares` — **not forced** (changed from this design: FORCE would filter the owner, which runs migrations and data backfills; the owner is the system pool instead of a BYPASSRLS `atsiq_system`). Prod switches `DATABASE_URL` to `atsiq_app` per `rls-cutover.md`. Rollback = flip the secret back to the owner. | **yes**      |
| M4             | Coverage CI check, lint for `systemDb` imports, docs (SECURITY.md, AGENTS.md invariant, DEPLOYMENT-GCP.md, README, roadmap).                                                                                                                                                                                                                                              | —            |

Migration numbering continues from `0133`; every migration idempotent
(`DROP POLICY IF EXISTS` / `CREATE POLICY`) per AGENTS.md. `docs/er-diagram.md`
regenerated where schema changes.

### 5. Risks

- **Silent empty results** where context is missing — mitigated by M2 shadow
  run and by logging a warning when `atsiq_app` runs a statement with no org
  in scope.
- **Perf**: extra round trip per statement; may need batching for hot paths.
- **Pool**: `systemDb` needs its own small pool; total must stay under CNPG
  `max_connections` with 2 instances.
- **Prod deploy**: role creation needs the owner credential and a manual
  migrate Job (prod migrate hook is disabled); CNPG is scaled to zero nights
  and weekends, so deploy in IST working hours.

## Decisions requested

1. Approve the role split (owner / app / system / readonly).
2. Approve per-statement transaction wrapping over request-long transactions.
3. Approve `systemDb` allow-list for workers, platform admin and token
   resolution.
