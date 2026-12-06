-- Facts computed from a candidate's latest accepted CV, no AI
-- (src/server/candidates/cv-facts.server.ts), rebuilt with the concept index.
--   years  key = concept id (years in roles showing that field or a close one), or 'total'
--   degree key = 'level' (1 bachelor, 2 master, 3 doctorate)
--   shift  key = 'any'   (worked shifts, 24/7 or on-call)
-- Matching reads them for requirements of these kinds (years, degree, shifts).
-- Erased with the candidate.
create table if not exists candidate_facts (
  org_id uuid not null references organizations(id) on delete cascade,
  candidate_id uuid not null references candidates(id) on delete cascade,
  version_id uuid not null references candidate_cv_versions(id) on delete cascade,
  kind text not null check (kind in ('years', 'degree', 'shift')),
  key text not null,
  value numeric not null,
  evidence text,
  primary key (candidate_id, kind, key)
);
create index if not exists candidate_facts_org_idx on candidate_facts (org_id, kind, key);
