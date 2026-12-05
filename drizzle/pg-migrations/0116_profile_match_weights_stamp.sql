-- The weights a role's ranking last used, so screens can say when its scores
-- predate a weight change. '' = not known yet (never treated as outdated).
-- Additive and idempotent. Roll: node scripts/migrate-pg.mjs
alter table profile_match_runs add column if not exists weights_stamp text not null default '';
