-- A JD version filed from a person's own text or reused from another role is
-- always reviewed by a department head; a one-level requisition approval must
-- not sweep it up. Idempotent.
alter table public.job_descriptions
  add column if not exists requires_review boolean not null default false;
