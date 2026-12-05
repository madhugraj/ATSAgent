-- Meaning search (docs/search-meaning-study.md §8): embeddings of CV terms and
-- thesaurus concepts, so a CV term reaches the concept it means even when no
-- label spells it ("RAN optimisation" → Radio Access Network).
--
-- term_vectors: one embedding per distinct normalised CV term per organisation.
-- concept_vectors: one embedding per concept (its preferred name).
-- term_concept_links: the nearest concept of each term above the similarity
--   bar, read by the concept index rebuild (no AI at rebuild).
-- Idempotent. Roll: node scripts/migrate-pg.mjs
create extension if not exists vector;

create table if not exists term_vectors (
  org_id uuid not null references organizations(id) on delete cascade,
  term_norm text not null,
  embedding vector(768) not null,
  created_at timestamptz not null default now(),
  primary key (org_id, term_norm)
);

create table if not exists concept_vectors (
  concept_id uuid primary key references thesaurus_concepts(id) on delete cascade,
  org_id uuid references organizations(id) on delete cascade,
  label text not null,
  embedding vector(768) not null,
  created_at timestamptz not null default now()
);
create index if not exists concept_vectors_hnsw
  on concept_vectors using hnsw (embedding vector_cosine_ops);

create table if not exists term_concept_links (
  org_id uuid not null references organizations(id) on delete cascade,
  term_norm text not null,
  concept_id uuid not null references thesaurus_concepts(id) on delete cascade,
  similarity real not null,
  primary key (org_id, term_norm, concept_id)
);
create index if not exists term_concept_links_concept_idx on term_concept_links (org_id, concept_id);

-- The concept index records meaning links as their own source.
alter table candidate_concepts drop constraint if exists candidate_concepts_source_check;
alter table candidate_concepts add constraint candidate_concepts_source_check
  check (source in ('claim','ai','competency','meaning'));
