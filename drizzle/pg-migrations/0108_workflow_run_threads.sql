-- A workflow run's own thread (kind 'workflow'): the run's agents post their
-- request cards, results and ranked shortlist there, so a workflow reads like
-- the hiring-desk chat. Idempotent.
alter table public.hiring_conversations
  add column if not exists workflow_run_id uuid references public.workflow_runs(id) on delete set null;
-- One thread per run: concurrent advances cannot create a second.
drop index if exists public.hiring_conversations_workflow_run_idx;
create unique index if not exists hiring_conversations_workflow_run_idx
  on public.hiring_conversations (workflow_run_id) where workflow_run_id is not null;
alter table public.hiring_conversations drop constraint if exists hiring_conversations_kind_check;
alter table public.hiring_conversations add constraint hiring_conversations_kind_check
  check (kind in ('hiring', 'org_profile', 'workflow'));
