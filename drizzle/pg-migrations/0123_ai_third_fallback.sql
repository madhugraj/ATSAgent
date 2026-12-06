-- Third AI try (src/lib/ai-gateway.server.ts resolveThirdConfig).
--
-- organizations.ai_third_fallback: set only by a platform super user
--   (audited platform.org.ai_third_fallback). When on, a request the primary
--   and secondary providers both failed is tried once more on Gemini through
--   Vertex AI — with the organisation's own stored Vertex account, else the
--   platform's Google Cloud account. Off by default.
alter table organizations add column if not exists ai_third_fallback boolean not null default false;
