-- Field guard: a structured AI answer where a field came back but validation blanked
-- it ('dropped'), or the model left a field empty that the input clearly contains
-- ('missing'). Only the field name and the value's shape are stored — never content.
CREATE TABLE IF NOT EXISTS ai_field_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES organizations(id) ON DELETE CASCADE,
  feature text NOT NULL,
  field text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('dropped', 'missing')),
  shape text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_field_issues_org_time_idx ON ai_field_issues (org_id, created_at DESC);
