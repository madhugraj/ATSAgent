-- Shortlist "Hold" (TC-37): a recruiter can put a ranked candidate on hold with
-- a reason (kept in decision_note, at least 10 characters, checked by the
-- server). Widens the decision check to allow 'held'. Idempotent.
alter table profile_match_scores drop constraint if exists profile_match_scores_decision_check;
alter table profile_match_scores add constraint profile_match_scores_decision_check
  check (decision is null or decision in ('shortlisted', 'rejected', 'held'));
