-- What the candidate typed with an upload (ID type, name, masked ID number,
-- qualification) and the checks run on it (typed vs document vs our records).
-- Only the last four characters of a typed ID number are kept. Idempotent.

alter table onboarding_documents add column if not exists declared jsonb;
alter table onboarding_documents add column if not exists checks jsonb;
