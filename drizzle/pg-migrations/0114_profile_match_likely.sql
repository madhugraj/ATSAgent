-- Profile matching reviews every likely match, not only the top K: the quick
-- scan flags candidates with evidence for at least half the must-haves.
-- Additive and idempotent. Roll: node scripts/migrate-pg.mjs
alter table profile_match_scores add column if not exists likely_match boolean not null default false;
