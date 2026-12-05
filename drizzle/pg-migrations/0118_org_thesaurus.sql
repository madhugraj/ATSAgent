-- Organisation thesaurus (docs/org-glossary-plan.md): concepts, the labels they
-- are written with (abbreviation, synonym, translation…), relations between
-- concepts, and the concepts each requisition requirement names.
-- org_id null = platform layer; client_id set = one client's vocabulary.
-- Replaces the unreleased glossary_* tables. Idempotent. Roll: node scripts/migrate-pg.mjs
drop table if exists glossary_forms;
drop table if exists glossary_concepts;

create table if not exists thesaurus_concepts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references organizations(id) on delete cascade,
  client_id uuid references master_items(id) on delete cascade,
  label text not null,
  kind text not null default 'skill'
    check (kind in ('skill','tool','qualification','certification','domain','method','title','language','organisation')),
  sector text,
  private boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists thesaurus_concepts_unique
  on thesaurus_concepts (
    coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(label));

create table if not exists thesaurus_labels (
  id uuid primary key default gen_random_uuid(),
  concept_id uuid not null references thesaurus_concepts(id) on delete cascade,
  org_id uuid references organizations(id) on delete cascade,
  client_id uuid references master_items(id) on delete cascade,
  text text not null,
  text_norm text not null,
  lang text not null default 'en',
  type text not null default 'synonym'
    check (type in ('preferred','abbreviation','synonym','translation','hidden')),
  case_sensitive boolean not null default false,
  trust text not null default 'suggested'
    check (trust in ('suggested','evidence','approved','blocked')),
  source text not null
    check (source in ('platform','cv_pair','jd_pair','cv_skill','ai_link','learned_miss','person')),
  evidence integer not null default 1,
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  checked_at timestamptz,
  check_note text,
  check_signals jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists thesaurus_labels_unique
  on thesaurus_labels (
    coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid),
    concept_id, lang, text_norm, case_sensitive);
create index if not exists thesaurus_labels_org_norm_idx on thesaurus_labels (org_id, text_norm);

create table if not exists thesaurus_relations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references organizations(id) on delete cascade,
  from_concept uuid not null references thesaurus_concepts(id) on delete cascade,
  to_concept uuid not null references thesaurus_concepts(id) on delete cascade,
  type text not null check (type in ('narrower','related','not_same')),
  created_at timestamptz not null default now()
);
create unique index if not exists thesaurus_relations_unique
  on thesaurus_relations (
    coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid),
    from_concept, to_concept, type);

create table if not exists requirement_concepts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  requisition_id uuid not null references requisitions(id) on delete cascade,
  requirement text not null,
  concept_id uuid not null references thesaurus_concepts(id) on delete cascade,
  created_at timestamptz not null default now()
);
create unique index if not exists requirement_concepts_unique
  on requirement_concepts (requisition_id, requirement, concept_id);
create index if not exists requirement_concepts_org_idx on requirement_concepts (org_id, requisition_id);

-- Documents the thesaurus has read (each CV or requisition counts once), so the
-- background sweep is idempotent. Holds ids only, never text.
create table if not exists thesaurus_documents (
  org_id uuid not null references organizations(id) on delete cascade,
  kind text not null check (kind in ('cv','jd','link','skill','concept')),
  doc_id uuid not null,
  seen_at timestamptz not null default now(),
  primary key (kind, doc_id)
);
create index if not exists thesaurus_documents_org_idx on thesaurus_documents (org_id, kind);
