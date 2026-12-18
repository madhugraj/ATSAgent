-- Interview scheduling guards (RCA REQ-2026-003, December 2026).
--
-- 1. One live Interview coordinator run per application: two events for the
--    same candidate no longer start two coordinators that each offer times
--    (duplicate panel e-mails, offers replacing each other). A second start
--    while one is live is folded into it (runtime startRun dedupe).
-- (One live round per application and level is enforced where rounds are
-- booked — scheduleInterviewCore fills the placeholder or refuses — not by an
-- index: tests and history keep several rows per level.)
-- Idempotent.

create unique index if not exists agent_runs_active_application_interview_key
  on agent_runs (org_id, agent_type, subject_id)
  where subject_type = 'application'
    and agent_type = 'interview'
    and status in ('queued', 'running', 'awaiting_human')
    and mode = 'live';
