-- Meaning search from the Talent pool search box (src/server/thesaurus/semantic-search.server.ts):
-- a query's nearest CV terms by embedding. An HNSW index on term_vectors keeps
-- that lookup off a full scan (concept_vectors has had one since 0121).
-- Idempotent. Roll: node scripts/migrate-pg.mjs
create index if not exists term_vectors_hnsw
  on term_vectors using hnsw (embedding vector_cosine_ops);
