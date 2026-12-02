-- CV templates M4/M5: formatted-CV drafts a person reviews and downloads.
-- Idempotent. Deleted with the candidate (erasure cascades).
CREATE TABLE IF NOT EXISTS public.candidate_formatted_cvs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  candidate_id uuid NOT NULL REFERENCES public.candidates(id) ON DELETE CASCADE,
  template_key text NOT NULL DEFAULT 'standard',
  template_name text NOT NULL DEFAULT 'Standard',
  title text NOT NULL,
  markdown text NOT NULL,
  dropped jsonb NOT NULL DEFAULT '[]'::jsonb,
  anonymise boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  agent_run_id uuid REFERENCES public.agent_runs(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS candidate_formatted_cvs_candidate_idx
  ON public.candidate_formatted_cvs (org_id, candidate_id, created_at);
