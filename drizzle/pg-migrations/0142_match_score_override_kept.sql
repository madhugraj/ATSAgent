-- A recruiter's override survives a re-score (TC-35): the save carries the
-- previous score's override verdict and reason onto the new score and marks it
-- kept, so the Matching page asks for it to be reviewed. Idempotent.
alter table match_scores add column if not exists override_kept boolean not null default false;
