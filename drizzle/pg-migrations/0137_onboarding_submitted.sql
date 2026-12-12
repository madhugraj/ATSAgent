-- The candidate's highest education (typed), their signed declaration that what
-- they gave is true (the offer may be withdrawn if later proof shows otherwise)
-- and when they pressed "Submit to HR" on their upload page. Idempotent.
alter table onboarding_declarations add column if not exists education jsonb;
alter table onboarding_declarations add column if not exists attested_at timestamptz;
alter table onboarding_declarations add column if not exists attestation_version text;
alter table onboarding_declarations add column if not exists sent_to_hr_at timestamptz;
