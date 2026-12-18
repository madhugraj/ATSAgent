# Security, privacy and data storage: SOC 2 status

**One place for the whole picture.** Other documents hold the detail
(SECURITY.md, docs/security/rls-design.md, rls-cutover.md); this page says
what is protected, what is proven, what is still open, and who owns it.
Update it in the same change as any control.
This is the internal engineering note. The auditor-facing control description
is docs/security/soc2-controls.md, which platform super admins see at Platform →
SOC 2 controls (/platform-soc2); when a gap here closes, update the matching
control and exception there.

Last checked: 2026-12-16. Prod runs `8a853c9d` (dev/combined; Helm release `ats-agent` revision 110, deployed 2026-12-15). Checked on the production database on 2026-12-16: the app connects as `scouts`, the table owner; RLS is enabled (not forced) on 144 of 162 tables; none of the `atsiq_app`, `atsiq_system` or `atsiq_readonly` roles exist. So RLS is installed but filters nothing the app does: the database-role switch (§8 step 7) is not done. Migrations 0138 and 0139 are recorded as applied on 2026-12-14 at 02:38 UTC; 0138 created no roles because `scouts` has no CREATEROLE.

SOC 2 is an audit by an independent CPA firm, not something software can
claim on its own. This page tracks readiness for the Security, Confidentiality
and Privacy criteria. "Done" means built and tested; "In prod" means live.

## 1. Data at rest

| Control                                                                                          | Status                                                                                             | Evidence                                      |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Stored credentials (OAuth, SMTP, AI keys) encrypted, AES-256-GCM                                 | In prod                                                                                            | `src/server/crypto.ts` `encryptSecret`        |
| Stored files (CVs, documents, recordings) encrypted, AES-256-GCM                                 | In prod (#259); one-time backfill `scripts/encrypt-at-rest.ts` being run by the onboarding session | `src/server/storage.ts`                       |
| Sensitive onboarding fields (extracted text, declarations, pay, experience, education) encrypted | In prod (#259)                                                                                     | encrypted column types in `drizzle/schema.ts` |
| Keys derived per use (HKDF) from `SECRET_ENCRYPTION_KEY`, held in the Kubernetes secret          | In prod                                                                                            | `src/server/crypto.ts`                        |
| Database disks                                                                                   | Google persistent disks (encrypted by Google by default)                                           | —                                             |
| Laptop disk (local copies)                                                                       | FileVault on                                                                                       | `fdesetup status`                             |

## 2. Tenant isolation (who can see which organisation's data)

| Control                                                                                                     | Status                                                                                                                                                                                       | Evidence                                                                              |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Every tenant query filters on `org_id` in app code                                                          | In prod                                                                                                                                                                                      | AGENTS.md invariant, `src/lib/auth.middleware.ts`                                     |
| Postgres row-level security on 143 tenant tables + pool shares                                              | **Installed, not enforced**: enabled, not forced, on 144 of 162 tables (checked 2026-12-16; PRs #255–#258, #260, released in #261). The app connects as the owner, so RLS does not filter it | migration 0139, `scripts/rls-enforce.test.ts`, live runs on 2026-12-12 and 2026-12-13 |
| App connects as `atsiq_app` (filtered); migrations and cross-org jobs as owner                              | **Not in prod**: the app connects as `scouts`, the owner (checked 2026-12-16); this is the cutover step in the deploy plan below                                                             | `docs/security/rls-cutover.md`                                                        |
| Public links, agent runs, outbox email scoped to one organisation                                           | In prod (#260, released in #261, live 2026-12-15)                                                                                                                                            | `src/server/link-scope.ts`                                                            |
| CI blocks new tenant tables without RLS, and new cross-org code                                             | In CI on dev/combined since #261                                                                                                                                                             | `scripts/check-rls-coverage.ts`, `scripts/check-system-scope.ts`                      |
| Remaining cron jobs (CV processing, syncs, distribution, screening prep, boards, inbox) narrowed to one org | Open: follow-up                                                                                                                                                                              | rls-design.md §2b                                                                     |

## 3. Access, accounts and audit

| Control                                                             | Status                                                                                                                                                                                                                                                                                                                                 | Evidence              |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Sessions in the database, Secure/HttpOnly cookies, scrypt passwords | In prod                                                                                                                                                                                                                                                                                                                                | SECURITY.md           |
| Step-up re-authentication for offer release and bulk reject         | In prod                                                                                                                                                                                                                                                                                                                                | SECURITY.md           |
| Privileged actions written to `audit_log`                           | In prod                                                                                                                                                                                                                                                                                                                                | `src/server/audit.ts` |
| Rate limits on public routes and RPCs                               | In prod                                                                                                                                                                                                                                                                                                                                | `src/server.ts`       |
| Separate database roles (app / system / read-only)                  | **Not in prod**: none of the three roles exist (checked 2026-12-16). 0138 is recorded in `pg_migrations` as applied on 2026-12-14 at 02:38 UTC, but it skipped creating the roles because the owner `scouts` has neither superuser nor CREATEROLE (checked 2026-12-16); `atsiq_app` is created by the database operator at the cutover | rls-cutover.md        |
| Database-level audit log (pgaudit)                                  | **Open**                                                                                                                                                                                                                                                                                                                               | —                     |
| Who has prod database / cluster access, reviewed quarterly          | **Open (organisational)**                                                                                                                                                                                                                                                                                                              | —                     |

## 4. Data in transit

| Control                                                                             | Status                                                          | Evidence                  |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------- |
| HTTPS for every user-facing request                                                 | In prod                                                         | GKE gateway + certificate |
| App to database inside the cluster                                                  | **Not encrypted**: 6 of 6 connections without TLS on 2026-12-13 | `pg_stat_ssl`             |
| Fix: `sslmode=require` in `DATABASE_URL` (the database operator already serves TLS) | **Open**: next change after the cutover                         | —                         |

## 5. Backups and recovery

| Control                                              | Status                                                                                       | Evidence          |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------- |
| Database backups (scheduled, encrypted, off-cluster) | **Unknown**: my account cannot read the backup resources; none are defined in our Helm chart | needs a GCP admin |
| Restore tested                                       | **Open**                                                                                     | —                 |
| Code backups                                         | `git bundle` to gs://atsiq/backups                                                           | —                 |

## 6. Local and test data

| Item                                                                                              | Status                                                              |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Real customer data on the laptop: `atsagent_manning` and four other Manning copies (about 1.3 GB) | **Open**: mask or delete; real-data copies should live only in prod |
| More than 30 leftover test databases                                                              | Clean-up (no real data)                                             |
| Test servers on cloned data must have email turned off                                            | Rule recorded after emails went out on 2026-12-13                   |

## 7. Organisational (not code: your decisions)

- A named security owner, and named owners for each control above.
- Written policies: access control, incident response, vendor management, data retention and erasure, change management.
- Choosing an auditor, a readiness assessment, then a Type I and later a Type II report.
- Employee security training and background checks.

## 8. One-shot deployment plan

Status on 2026-12-16: steps 1–6 are done (merged as #261 on 2026-12-13, deployed at `8a853c9d` on 2026-12-15; 0138 and 0139 are recorded in the migration ledger, `public.pg_migrations`, as applied on 2026-12-14 at 02:38 UTC). Steps 7 and 8, the cutover and its checks, are still to do. Because 0139 is already recorded there, the migrate Job will not run its grants again once `atsiq_app` exists: grant the tables by hand at the cutover (rls-cutover.md, step 3).

Everything code-side ships together from one tested branch.

1. **Review**: PRs #255–#258 and #260 get reviewer verdicts.
2. **Merge** the stack into dev/combined (the branch `release/soc2` is that merge, tested).
3. **Announce** the deploy to the other sessions with the sha, during working hours (the database is scaled down at night and on weekends).
4. **Image** built from the exact dev/combined tip.
5. **Migrate**: run the manual migrate Job. This applies 0138 and 0139. Prod behaviour does not change yet, because the app still connects as the owner.
6. **Deploy** the image with Helm.
7. **Cutover** (rls-cutover.md):
   - Create the `ats-agent-db-app` secret.
   - Deploy with `postgres.appRole.enabled=true`.
   - Point `DATABASE_URL` at `atsiq_app` and `DATABASE_URL_SYSTEM` at the owner.
   - Restart.
8. **Verify**: sign-in, counts, platform console, a public link, cron returns, and no RLS errors in the logs.
9. **Rollback** if needed: point `DATABASE_URL` back at the owner and restart. Nothing else needs undoing.

Steps 5–6 and 7 can be one maintenance window or two. Doing 7 a day later
keeps the code deploy and the database-role switch separate, which makes any
problem easier to pin down.
