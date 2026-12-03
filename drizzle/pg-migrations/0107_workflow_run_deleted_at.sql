-- A workflow run a person deleted from the hiring desk: hidden, record kept.
-- Idempotent.
ALTER TABLE public.workflow_runs ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
