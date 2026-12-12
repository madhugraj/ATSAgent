-- What the candidate declares on their upload page: consent to collect and
-- verify their documents, their employment history and their current pay —
-- with the checks run against the CV and the pay & availability form. One row
-- per application. Idempotent.

create table if not exists onboarding_declarations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  candidate_id uuid not null references candidates(id) on delete cascade,
  consent_at timestamptz,
  consent_version text,
  experience jsonb,
  pay jsonb,
  checks jsonb,
  submitted_at timestamptz,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create unique index if not exists onboarding_declarations_application_key
  on onboarding_declarations (org_id, application_id);
