-- Competencies a candidate's work shows (docs/search-meaning-study.md §3B):
-- each a thesaurus concept with the CV claims that show it. Derived once per
-- accepted CV version; re-derived when the organisation's requirement
-- vocabulary changes (vocab_stamp). Erased with the candidate.
-- Idempotent. Roll: node scripts/migrate-pg.mjs
create table if not exists candidate_competencies (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  candidate_id uuid not null references candidates(id) on delete cascade,
  version_id uuid not null references candidate_cv_versions(id) on delete cascade,
  concept_id uuid not null references thesaurus_concepts(id) on delete cascade,
  claim_ids uuid[] not null,
  passage text not null,
  strength text not null check (strength in ('demonstrated','inferred')),
  created_at timestamptz not null default now(),
  unique (candidate_id, concept_id)
);
create index if not exists candidate_competencies_candidate_idx
  on candidate_competencies (org_id, candidate_id);

-- One row per candidate: which CV version and vocabulary it was derived from.
create table if not exists candidate_competency_runs (
  candidate_id uuid primary key references candidates(id) on delete cascade,
  org_id uuid not null references organizations(id) on delete cascade,
  version_id uuid not null references candidate_cv_versions(id) on delete cascade,
  vocab_stamp text not null,
  ran_at timestamptz not null default now()
);
create index if not exists candidate_competency_runs_org_idx on candidate_competency_runs (org_id);
