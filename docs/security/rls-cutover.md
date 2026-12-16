# Row-level security — production cutover (M3)

Design: [rls-design.md](rls-design.md). This runbook switches production to
the tenant role `atsiq_app`, after which Postgres itself refuses cross-tenant
reads and writes.

## How it works after M3

| Connection            | Role             | Sees                                  |
| --------------------- | ---------------- | ------------------------------------- |
| `DATABASE_URL`        | `atsiq_app`      | only rows of `app.org_id`; none unset |
| `DATABASE_URL_SYSTEM` | owner (`scouts`) | every row (owner, RLS not forced)     |
| migrate Job           | owner            | every row                             |

Migration 0139 enables RLS on all tenant tables **without FORCE**. The owner
is not filtered, so migrations (including data backfills) and the
`withSystem` paths keep working. Applying 0139 while the app still connects
as the owner changes nothing; step 4 is the actual switch.

## Steps

Do these in working hours. CNPG is scaled down 21:00–08:00 IST and on
weekends. Announce the deploy to the other sessions first.

1. **Secret for the tenant role**:

   ```bash
   kubectl -n ats-agent-prod create secret generic ats-agent-db-app \
     --type=kubernetes.io/basic-auth \
     --from-literal=username=atsiq_app \
     --from-literal=password="$(openssl rand -hex 24)"
   ```

2. **Create the role**: `helm upgrade` with `--set postgres.appRole.enabled=true`
   (plus the usual `-f values-prod.yaml` and image tag). Then check:

   ```bash
   kubectl -n ats-agent-prod get cluster ats-agent-db -o jsonpath='{.status.managedRolesStatus}'
   ```

   `atsiq_app` should be listed under `byStatus.reconciled`.

3. **Migrate**: run the manual migrate Job as usual. Migration 0139 grants the
   tables to `atsiq_app` and enables the policies.

   **Production (2026-12-16):** 0138 and 0139 are recorded in `pg_migrations`
   as applied on 2026-12-14 at 02:38 UTC. `scouts` has no CREATEROLE, so 0138
   created no roles, and 0139's grants skipped `atsiq_app` because it did not
   exist. The Job will not run either again. After step 2, run the grant block
   once by hand as the owner (`scouts`):

   ```sql
   grant usage on schema public to atsiq_app;
   grant select, insert, update, delete on all tables in schema public to atsiq_app;
   grant usage, select on all sequences in schema public to atsiq_app;
   alter default privileges in schema public grant select, insert, update, delete on tables to atsiq_app;
   alter default privileges in schema public grant usage, select on sequences to atsiq_app;
   ```

   Then check from the primary:

   ```sql
   select count(*) from pg_class where relrowsecurity;          -- 144
   select has_table_privilege('atsiq_app', 'candidates', 'select'); -- t
   ```

4. **Switch the app**: in `ats-agent-env`, set:
   - `DATABASE_URL_SYSTEM` = the current owner URL (`scouts`)
   - `DATABASE_URL` = the same host and database, user `atsiq_app`, with the password from step 1

   Restart the app and voice-worker deployments.

5. **Verify** (about 10 minutes):
   - Sign in. The dashboard counts match yesterday's numbers.
   - The platform console lists every organisation.
   - The public apply page loads, and an offer or upload link opens.
   - Search the logs for `row-level security` and `permission denied`. There should be none.
   - The agent tick and email outbox crons return 200.

## Rollback

Set `DATABASE_URL` back to the owner URL and restart. The owner is not
filtered, so every policy stops mattering at once. No migration needs to be
undone. If you must remove the policies entirely, apply `drizzle/rls/off.sql`
as the owner.

## Afterwards

- A new `org_id` table needs its own migration that enables RLS and adds the
  `tenant_isolation` policy (copy the block from `drizzle/rls/policies.sql`).
  CI fails otherwise (`scripts/check-rls-coverage.ts`).
- M4 narrows the worker and token paths from system scope to
  `withOrg(row.orgId)`, and lints the `withSystem` allow-list.
