-- Reuse unchanged scores (src/lib/score-reuse.server.ts): every AI score of an
-- application is kept under a fingerprint of its inputs, so a re-score with
-- nothing changed returns the same score instead of a fresh model run.
-- Erased with the application (cascade). match_scores.input_hash records which
-- inputs a saved score came from, so "already on record" is read from the saved
-- score itself (null for scores written by other paths). Idempotent.
alter table match_scores add column if not exists input_hash text;
create table if not exists match_score_cache (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  input_hash text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
create unique index if not exists match_score_cache_app_hash_key
  on match_score_cache (org_id, application_id, input_hash);

alter table match_score_cache enable row level security;
drop policy if exists tenant_isolation on match_score_cache;
drop policy if exists rls_shadow on match_score_cache;
create policy tenant_isolation on match_score_cache
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
