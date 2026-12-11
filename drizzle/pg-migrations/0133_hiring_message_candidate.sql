-- Hiring desk messages name the candidate they are about (application_id), so
-- the chat can group and filter a requisition's thread by candidate. Null means
-- the message is about the requisition as a whole. Backfilled from the agent
-- run or request a message's card points at, when that run's subject is an
-- application. Idempotent.

alter table hiring_messages
  add column if not exists application_id uuid references applications(id) on delete set null;

create index if not exists hiring_messages_application_idx
  on hiring_messages (application_id) where application_id is not null;

update hiring_messages m
set application_id = r.subject_id
from agent_runs r
where m.application_id is null
  and m.card ? 'runId'
  and r.id::text = m.card ->> 'runId'
  and r.org_id = m.org_id
  and r.subject_type = 'application'
  and exists (select 1 from applications a where a.id = r.subject_id);

update hiring_messages m
set application_id = r.subject_id
from agent_tasks t join agent_runs r on r.id = t.run_id
where m.application_id is null
  and m.card ? 'taskId'
  and t.id::text = m.card ->> 'taskId'
  and t.org_id = m.org_id
  and r.subject_type = 'application'
  and exists (select 1 from applications a where a.id = r.subject_id);
