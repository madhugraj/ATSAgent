-- Recruiter incentive scheme, one row per organisation (Home → Team
-- performance and its settings). The table was declared in drizzle/schema.ts
-- but no migration ever created it, so getHrPerformance failed everywhere.
CREATE TABLE IF NOT EXISTS hr_incentive_schemes (
  org_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  currency text NOT NULL DEFAULT 'INR',
  target_closures_per_month integer NOT NULL DEFAULT 3,
  payout_per_closure numeric NOT NULL DEFAULT '10000',
  quality_bands jsonb NOT NULL DEFAULT '[{"min_score":85,"multiplier":1.2},{"min_score":70,"multiplier":1},{"min_score":0,"multiplier":0.8}]'::jsonb,
  monthly_cap numeric,
  notes text,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
