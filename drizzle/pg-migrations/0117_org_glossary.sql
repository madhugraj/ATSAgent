-- Organisation glossary (docs/org-glossary-plan.md): concepts and the ways they
-- are written (abbreviations, synonyms, translations, local titles), per
-- organisation and optionally per client. org_id null is reserved for platform
-- packs. Additive and idempotent. Roll: node scripts/migrate-pg.mjs
create table if not exists glossary_concepts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references organizations(id) on delete cascade,
  label text not null,
  domain text,
  created_at timestamptz not null default now()
);
create unique index if not exists glossary_concepts_org_label_unique
  on glossary_concepts (coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(label));

create table if not exists glossary_forms (
  id uuid primary key default gen_random_uuid(),
  concept_id uuid not null references glossary_concepts(id) on delete cascade,
  org_id uuid references organizations(id) on delete cascade,
  client_id uuid references master_items(id) on delete cascade,
  term text not null,
  term_display text not null,
  lang text not null default 'en',
  form text not null default 'synonym'
    check (form in ('abbreviation','synonym','translation','local_title','product','spelling')),
  contexts text[] not null default '{}',
  source text not null
    check (source in ('platform','ai_expansion','learned_miss','ingest_mining','person')),
  status text not null default 'suggested' check (status in ('suggested','approved','blocked')),
  evidence integer not null default 1,
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists glossary_forms_unique
  on glossary_forms (
    coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid),
    concept_id, lang, term);
create index if not exists glossary_forms_org_status_idx on glossary_forms (org_id, status);
