-- Profile matching reviews down to a reach that grows while the AI keeps
-- finding strong fits (not a fixed top K). Additive and idempotent.
-- Roll: node scripts/migrate-pg.mjs
alter table profile_match_runs add column if not exists review_reach integer not null default 0;
