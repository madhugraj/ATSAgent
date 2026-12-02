-- CV templates (docs/cv-template-scope.md): allow content_templates.kind = 'cv'.
-- Idempotent: widens the kind check only when it does not already admit 'cv'.
DO $$
DECLARE
  current_def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO current_def
    FROM pg_constraint WHERE conname = 'content_templates_kind_check';
  IF current_def IS NULL OR current_def NOT LIKE '%''cv''%' THEN
    ALTER TABLE public.content_templates DROP CONSTRAINT IF EXISTS content_templates_kind_check;
    ALTER TABLE public.content_templates ADD CONSTRAINT content_templates_kind_check
      CHECK (kind in ('linkedin_post', 'jd', 'job_card', 'offer_letter', 'cv'));
  END IF;
END $$;
