-- When the candidate pressed "Submit to HR" on their upload page. Idempotent.
alter table onboarding_declarations add column if not exists sent_to_hr_at timestamptz;
