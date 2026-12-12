-- Private links candidates use to upload pre-onboarding documents instead of
-- mailing them to the careers inbox. Only the SHA-256 of each token is stored;
-- one live link per application (issuing a new one revokes the last). Idempotent.

create table if not exists document_upload_links (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  candidate_id uuid not null references candidates(id) on delete cascade,
  token_hash text not null,
  doc_types jsonb not null default '[]'::jsonb,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  uploads integer not null default 0,
  last_upload_at timestamptz,
  created_by text,
  created_at timestamptz not null default now()
);

create unique index if not exists document_upload_links_token_key
  on document_upload_links (token_hash);
create index if not exists document_upload_links_application_idx
  on document_upload_links (org_id, application_id);
