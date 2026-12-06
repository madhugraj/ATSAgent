-- Offline insight building (src/server/insights.server.ts).
--
-- org_insight_builds: per organisation, the stored organisation ontology and
--   the stamp of the inputs it was built from (rebuilt offline only when new
--   CVs or requisitions changed the stamp), and an administrator's
--   "Rebuild now" request, which opens the offline window for that
--   organisation until its queues are empty.
-- candidate_competency_runs.vocab_ids: the requirement concepts a CV was last
--   read against, so a new requirement concept re-reads only CVs that may
--   show it, and only for that concept.
-- Idempotent. Roll: node scripts/migrate-pg.mjs
create table if not exists org_insight_builds (
  org_id uuid primary key references organizations(id) on delete cascade,
  requested_at timestamptz,
  requested_by uuid references users(id) on delete set null,
  ontology jsonb,
  ontology_stamp text,
  built_at timestamptz
);

alter table candidate_competency_runs
  add column if not exists vocab_ids uuid[] not null default '{}';
