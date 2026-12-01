-- Secondary AI provider: when the organisation's primary provider refuses or fails
-- a request (spending cap, bad key, outage, timeout), the gateway retries it once on
-- this provider/model with the organisation's own key for it. Null = no fallback.
ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS fallback_provider text;
ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS fallback_model text;
DO $$ BEGIN
  ALTER TABLE ai_settings ADD CONSTRAINT ai_settings_fallback_provider_check
    CHECK (fallback_provider IS NULL OR fallback_provider IN ('openai', 'anthropic', 'google'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Ledger: this request was served by the secondary provider after the primary failed.
ALTER TABLE ai_usage_events ADD COLUMN IF NOT EXISTS served_by_fallback boolean NOT NULL DEFAULT false;
