-- Microsoft 365 careers mailbox connection (src/lib/m365-mailbox.server.ts).
-- Data only: one more provider row per organisation, matching the catalog in
-- src/server/integration-seeds.server.ts. Credentials stay in
-- integration_credentials (encrypted); progress is a watermark in config.
INSERT INTO "source_integrations"
  ("org_id", "provider", "label", "enabled", "category", "config", "credential_fields")
SELECT o.id, 'm365_mailbox', 'Microsoft 365 careers mailbox', false, 'sourcing', '{}'::jsonb,
       ARRAY['tenant_id','client_id','client_secret','mailbox']::text[]
FROM "organizations" o
WHERE o."status" IN ('active', 'pending')
ON CONFLICT DO NOTHING;
