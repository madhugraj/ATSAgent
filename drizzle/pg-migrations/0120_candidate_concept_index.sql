-- Concept index (docs/search-meaning-study.md §7): search and matching read
-- concepts, not words.
--
-- candidate_terms: what each CV claim shows, named once per accepted CV
-- version — skill claims as written, and the skills, tools and domains the AI
-- reads from roles, projects and achievements. AI runs once per CV version.
--
-- candidate_concepts: those terms resolved to thesaurus concepts (plus the
-- candidate's competencies). Rebuilt from candidate_terms without AI whenever
-- the thesaurus changes. Both erase with the candidate.
-- Idempotent. Roll: node scripts/migrate-pg.mjs
create table if not exists candidate_terms (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  candidate_id uuid not null references candidates(id) on delete cascade,
  version_id uuid not null references candidate_cv_versions(id) on delete cascade,
  claim_id uuid not null references candidate_claims(id) on delete cascade,
  term text not null,
  term_norm text not null,
  strength text not null check (strength in ('demonstrated','listed','inferred')),
  source text not null check (source in ('claim','ai'))
);
create index if not exists candidate_terms_candidate_idx on candidate_terms (org_id, candidate_id);
create index if not exists candidate_terms_norm_idx on candidate_terms (org_id, term_norm);

create table if not exists candidate_term_runs (
  candidate_id uuid primary key references candidates(id) on delete cascade,
  org_id uuid not null references organizations(id) on delete cascade,
  version_id uuid not null references candidate_cv_versions(id) on delete cascade,
  ran_at timestamptz not null default now()
);
create index if not exists candidate_term_runs_org_idx on candidate_term_runs (org_id);

create table if not exists candidate_concepts (
  org_id uuid not null references organizations(id) on delete cascade,
  candidate_id uuid not null references candidates(id) on delete cascade,
  concept_id uuid not null references thesaurus_concepts(id) on delete cascade,
  claim_id uuid not null references candidate_claims(id) on delete cascade,
  version_id uuid not null references candidate_cv_versions(id) on delete cascade,
  term text not null,
  strength text not null check (strength in ('demonstrated','listed','inferred')),
  source text not null check (source in ('claim','ai','competency')),
  primary key (candidate_id, concept_id)
);
create index if not exists candidate_concepts_concept_idx on candidate_concepts (org_id, concept_id);
