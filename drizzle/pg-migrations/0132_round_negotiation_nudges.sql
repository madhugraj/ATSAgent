-- Round negotiations N2 (docs/round-negotiation-plan.md): the escalation ladder
-- for an overdue step — how many times it has been acted on and when. Reset
-- whenever the step changes. Idempotent.
alter table round_negotiations add column if not exists nudges integer not null default 0;
alter table round_negotiations add column if not exists nudged_at timestamptz;
