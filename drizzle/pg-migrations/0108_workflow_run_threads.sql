-- A workflow run's own thread (kind 'workflow'): the run's agents post their
-- request cards, results and ranked shortlist there, so a workflow reads like
-- the hiring-desk chat. Idempotent.
alter table public.hiring_conversations
  add column if not exists workflow_run_id uuid references public.workflow_runs(id) on delete set null;
create index if not exists hiring_conversations_workflow_run_idx
  on public.hiring_conversations (workflow_run_id);
alter table public.hiring_conversations drop constraint if exists hiring_conversations_kind_check;
alter table public.hiring_conversations add constraint hiring_conversations_kind_check
  check (kind in ('hiring', 'org_profile', 'workflow'));
