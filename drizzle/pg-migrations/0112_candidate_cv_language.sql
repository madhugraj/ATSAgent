-- Language a CV document is written in (not the languages the candidate
-- speaks). Filled by the app from resume_text; cv_language_of is the md5 of
-- the text it was detected from, so edited CVs are re-detected.
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS cv_language text;
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS cv_language_of text;
CREATE INDEX IF NOT EXISTS candidates_org_cv_language_idx ON candidates (org_id, cv_language);
