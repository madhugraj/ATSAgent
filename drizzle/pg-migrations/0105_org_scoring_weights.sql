-- Organisation default scoring weights, copied into each new requisition.
-- Null keeps the built-in split. Idempotent.
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS scoring_weights jsonb;
