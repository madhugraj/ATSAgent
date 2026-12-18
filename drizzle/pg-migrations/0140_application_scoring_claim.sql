-- Server-side in-flight guard for scoring (src/lib/scoring-lease.server.ts):
-- a scoring run claims the application by setting this timestamp and clears it
-- when it ends, so a double click, a second tab or the background scorer can
-- never start a second AI run on the same application. A claim older than ten
-- minutes is treated as abandoned. Idempotent.
alter table applications add column if not exists scoring_started_at timestamptz;
