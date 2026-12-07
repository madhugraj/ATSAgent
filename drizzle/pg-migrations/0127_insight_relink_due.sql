-- Meaning links (src/server/thesaurus/meaning.server.ts): new concepts can change
-- where any term resolves, which needs every term relinked. While a build is
-- still adding concepts, that full relink is put off and noted here; it runs
-- once when the organisation's insight queues are empty (or after two hours),
-- instead of on every tick of the build.
-- Idempotent. Roll: node scripts/migrate-pg.mjs
alter table org_insight_builds
  add column if not exists relink_due_at timestamptz;
