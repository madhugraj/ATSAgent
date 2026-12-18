-- Row-level security M3 (docs/security/rls-design.md): turn tenant isolation on.
--
-- RLS is ENABLED but not FORCED, so the table owner — this migration, and the
-- system pool (DATABASE_URL_SYSTEM) — still sees every row. Only non-owner
-- roles are filtered: atsiq_app sees the rows of the organisation in
-- app.org_id, and nothing without one. Applying this while the app still
-- connects as the owner changes nothing; the cutover is switching
-- DATABASE_URL to atsiq_app (runbook: docs/security/rls-cutover.md).
--
-- Grants from 0138 are repeated because in production the roles are created
-- by the CNPG operator (managed roles) after 0138 already ran. Idempotent.

do $$
declare
  r text;
begin
  foreach r in array array['atsiq_app', 'atsiq_system'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('grant usage on schema public to %I', r);
      execute format('grant select, insert, update, delete on all tables in schema public to %I', r);
      execute format('grant usage, select on all sequences in schema public to %I', r);
      execute format('alter default privileges in schema public grant select, insert, update, delete on tables to %I', r);
      execute format('alter default privileges in schema public grant usage, select on sequences to %I', r);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'atsiq_readonly') then
    grant usage on schema public to atsiq_readonly;
    grant select on all tables in schema public to atsiq_readonly;
    alter default privileges in schema public grant select on tables to atsiq_readonly;
  end if;
end $$;


alter table agent_blueprint_keys enable row level security;
drop policy if exists tenant_isolation on agent_blueprint_keys;
drop policy if exists rls_shadow on agent_blueprint_keys;
create policy tenant_isolation on agent_blueprint_keys
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table agent_cost_rates enable row level security;
drop policy if exists tenant_isolation on agent_cost_rates;
drop policy if exists rls_shadow on agent_cost_rates;
create policy tenant_isolation on agent_cost_rates
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table agent_events enable row level security;
drop policy if exists tenant_isolation on agent_events;
drop policy if exists rls_shadow on agent_events;
create policy tenant_isolation on agent_events
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table agent_issues enable row level security;
drop policy if exists tenant_isolation on agent_issues;
drop policy if exists rls_shadow on agent_issues;
create policy tenant_isolation on agent_issues
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table agent_metrics_daily enable row level security;
drop policy if exists tenant_isolation on agent_metrics_daily;
drop policy if exists rls_shadow on agent_metrics_daily;
create policy tenant_isolation on agent_metrics_daily
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table agent_policies enable row level security;
drop policy if exists tenant_isolation on agent_policies;
drop policy if exists rls_shadow on agent_policies;
create policy tenant_isolation on agent_policies
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table agent_runs enable row level security;
drop policy if exists tenant_isolation on agent_runs;
drop policy if exists rls_shadow on agent_runs;
create policy tenant_isolation on agent_runs
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table agent_steps enable row level security;
drop policy if exists tenant_isolation on agent_steps;
drop policy if exists rls_shadow on agent_steps;
create policy tenant_isolation on agent_steps
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table agent_tasks enable row level security;
drop policy if exists tenant_isolation on agent_tasks;
drop policy if exists rls_shadow on agent_tasks;
create policy tenant_isolation on agent_tasks
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table agent_telemetry_settings enable row level security;
drop policy if exists tenant_isolation on agent_telemetry_settings;
drop policy if exists rls_shadow on agent_telemetry_settings;
create policy tenant_isolation on agent_telemetry_settings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table agent_workflow_grants enable row level security;
drop policy if exists tenant_isolation on agent_workflow_grants;
drop policy if exists rls_shadow on agent_workflow_grants;
create policy tenant_isolation on agent_workflow_grants
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table ai_field_issues enable row level security;
drop policy if exists tenant_isolation on ai_field_issues;
drop policy if exists rls_shadow on ai_field_issues;
create policy tenant_isolation on ai_field_issues
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table ai_interviews enable row level security;
drop policy if exists tenant_isolation on ai_interviews;
drop policy if exists rls_shadow on ai_interviews;
create policy tenant_isolation on ai_interviews
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table ai_provider_credentials enable row level security;
drop policy if exists tenant_isolation on ai_provider_credentials;
drop policy if exists rls_shadow on ai_provider_credentials;
create policy tenant_isolation on ai_provider_credentials
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table ai_redteam_checks enable row level security;
drop policy if exists tenant_isolation on ai_redteam_checks;
drop policy if exists rls_shadow on ai_redteam_checks;
create policy tenant_isolation on ai_redteam_checks
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table ai_settings enable row level security;
drop policy if exists tenant_isolation on ai_settings;
drop policy if exists rls_shadow on ai_settings;
create policy tenant_isolation on ai_settings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table ai_usage_events enable row level security;
drop policy if exists tenant_isolation on ai_usage_events;
drop policy if exists rls_shadow on ai_usage_events;
create policy tenant_isolation on ai_usage_events
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table applications enable row level security;
drop policy if exists tenant_isolation on applications;
drop policy if exists rls_shadow on applications;
create policy tenant_isolation on applications
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table assessment_settings enable row level security;
drop policy if exists tenant_isolation on assessment_settings;
drop policy if exists rls_shadow on assessment_settings;
create policy tenant_isolation on assessment_settings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table audit_log enable row level security;
drop policy if exists tenant_isolation on audit_log;
drop policy if exists rls_shadow on audit_log;
create policy tenant_isolation on audit_log
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table board_sync_state enable row level security;
drop policy if exists tenant_isolation on board_sync_state;
drop policy if exists rls_shadow on board_sync_state;
create policy tenant_isolation on board_sync_state
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table board_webhook_events enable row level security;
drop policy if exists tenant_isolation on board_webhook_events;
drop policy if exists rls_shadow on board_webhook_events;
create policy tenant_isolation on board_webhook_events
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table call_reviews enable row level security;
drop policy if exists tenant_isolation on call_reviews;
drop policy if exists rls_shadow on call_reviews;
create policy tenant_isolation on call_reviews
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_archive_imports enable row level security;
drop policy if exists tenant_isolation on candidate_archive_imports;
drop policy if exists rls_shadow on candidate_archive_imports;
create policy tenant_isolation on candidate_archive_imports
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_archive_items enable row level security;
drop policy if exists tenant_isolation on candidate_archive_items;
drop policy if exists rls_shadow on candidate_archive_items;
create policy tenant_isolation on candidate_archive_items
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_assessments enable row level security;
drop policy if exists tenant_isolation on candidate_assessments;
drop policy if exists rls_shadow on candidate_assessments;
create policy tenant_isolation on candidate_assessments
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_claims enable row level security;
drop policy if exists tenant_isolation on candidate_claims;
drop policy if exists rls_shadow on candidate_claims;
create policy tenant_isolation on candidate_claims
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_competencies enable row level security;
drop policy if exists tenant_isolation on candidate_competencies;
drop policy if exists rls_shadow on candidate_competencies;
create policy tenant_isolation on candidate_competencies
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_competency_runs enable row level security;
drop policy if exists tenant_isolation on candidate_competency_runs;
drop policy if exists rls_shadow on candidate_competency_runs;
create policy tenant_isolation on candidate_competency_runs
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_concepts enable row level security;
drop policy if exists tenant_isolation on candidate_concepts;
drop policy if exists rls_shadow on candidate_concepts;
create policy tenant_isolation on candidate_concepts
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_cv_versions enable row level security;
drop policy if exists tenant_isolation on candidate_cv_versions;
drop policy if exists rls_shadow on candidate_cv_versions;
create policy tenant_isolation on candidate_cv_versions
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_facts enable row level security;
drop policy if exists tenant_isolation on candidate_facts;
drop policy if exists rls_shadow on candidate_facts;
create policy tenant_isolation on candidate_facts
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_formatted_cvs enable row level security;
drop policy if exists tenant_isolation on candidate_formatted_cvs;
drop policy if exists rls_shadow on candidate_formatted_cvs;
create policy tenant_isolation on candidate_formatted_cvs
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_identity_keys enable row level security;
drop policy if exists tenant_isolation on candidate_identity_keys;
drop policy if exists rls_shadow on candidate_identity_keys;
create policy tenant_isolation on candidate_identity_keys
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_identity_settings enable row level security;
drop policy if exists tenant_isolation on candidate_identity_settings;
drop policy if exists rls_shadow on candidate_identity_settings;
create policy tenant_isolation on candidate_identity_settings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_merge_suggestions enable row level security;
drop policy if exists tenant_isolation on candidate_merge_suggestions;
drop policy if exists rls_shadow on candidate_merge_suggestions;
create policy tenant_isolation on candidate_merge_suggestions
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_merges enable row level security;
drop policy if exists tenant_isolation on candidate_merges;
drop policy if exists rls_shadow on candidate_merges;
create policy tenant_isolation on candidate_merges
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_notes enable row level security;
drop policy if exists tenant_isolation on candidate_notes;
drop policy if exists rls_shadow on candidate_notes;
create policy tenant_isolation on candidate_notes
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_ownership_events enable row level security;
drop policy if exists tenant_isolation on candidate_ownership_events;
drop policy if exists rls_shadow on candidate_ownership_events;
create policy tenant_isolation on candidate_ownership_events
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_referrals enable row level security;
drop policy if exists tenant_isolation on candidate_referrals;
drop policy if exists rls_shadow on candidate_referrals;
create policy tenant_isolation on candidate_referrals
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_term_runs enable row level security;
drop policy if exists tenant_isolation on candidate_term_runs;
drop policy if exists rls_shadow on candidate_term_runs;
create policy tenant_isolation on candidate_term_runs
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_terms enable row level security;
drop policy if exists tenant_isolation on candidate_terms;
drop policy if exists rls_shadow on candidate_terms;
create policy tenant_isolation on candidate_terms
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidate_verifications enable row level security;
drop policy if exists tenant_isolation on candidate_verifications;
drop policy if exists rls_shadow on candidate_verifications;
create policy tenant_isolation on candidate_verifications
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table candidates enable row level security;
drop policy if exists tenant_isolation on candidates;
drop policy if exists rls_shadow on candidates;
create policy tenant_isolation on candidates
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table capture_events enable row level security;
drop policy if exists tenant_isolation on capture_events;
drop policy if exists rls_shadow on capture_events;
create policy tenant_isolation on capture_events
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table comp_knowledge enable row level security;
drop policy if exists tenant_isolation on comp_knowledge;
drop policy if exists rls_shadow on comp_knowledge;
create policy tenant_isolation on comp_knowledge
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table compensation_details enable row level security;
drop policy if exists tenant_isolation on compensation_details;
drop policy if exists rls_shadow on compensation_details;
create policy tenant_isolation on compensation_details
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table compensation_requests enable row level security;
drop policy if exists tenant_isolation on compensation_requests;
drop policy if exists rls_shadow on compensation_requests;
create policy tenant_isolation on compensation_requests
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table concept_vectors enable row level security;
drop policy if exists tenant_isolation on concept_vectors;
drop policy if exists rls_shadow on concept_vectors;
create policy tenant_isolation on concept_vectors
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid or org_id is null)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table content_templates enable row level security;
drop policy if exists tenant_isolation on content_templates;
drop policy if exists rls_shadow on content_templates;
create policy tenant_isolation on content_templates
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table copilot_messages enable row level security;
drop policy if exists tenant_isolation on copilot_messages;
drop policy if exists rls_shadow on copilot_messages;
create policy tenant_isolation on copilot_messages
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table demand_outlooks enable row level security;
drop policy if exists tenant_isolation on demand_outlooks;
drop policy if exists rls_shadow on demand_outlooks;
create policy tenant_isolation on demand_outlooks
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table departments enable row level security;
drop policy if exists tenant_isolation on departments;
drop policy if exists rls_shadow on departments;
create policy tenant_isolation on departments
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table document_upload_links enable row level security;
drop policy if exists tenant_isolation on document_upload_links;
drop policy if exists rls_shadow on document_upload_links;
create policy tenant_isolation on document_upload_links
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table email_outbox enable row level security;
drop policy if exists tenant_isolation on email_outbox;
drop policy if exists rls_shadow on email_outbox;
create policy tenant_isolation on email_outbox
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table email_settings enable row level security;
drop policy if exists tenant_isolation on email_settings;
drop policy if exists rls_shadow on email_settings;
create policy tenant_isolation on email_settings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table evaluations enable row level security;
drop policy if exists tenant_isolation on evaluations;
drop policy if exists rls_shadow on evaluations;
create policy tenant_isolation on evaluations
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table exchange_rates enable row level security;
drop policy if exists tenant_isolation on exchange_rates;
drop policy if exists rls_shadow on exchange_rates;
create policy tenant_isolation on exchange_rates
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table hiring_conversations enable row level security;
drop policy if exists tenant_isolation on hiring_conversations;
drop policy if exists rls_shadow on hiring_conversations;
create policy tenant_isolation on hiring_conversations
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table hiring_messages enable row level security;
drop policy if exists tenant_isolation on hiring_messages;
drop policy if exists rls_shadow on hiring_messages;
create policy tenant_isolation on hiring_messages
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table hr_incentive_schemes enable row level security;
drop policy if exists tenant_isolation on hr_incentive_schemes;
drop policy if exists rls_shadow on hr_incentive_schemes;
create policy tenant_isolation on hr_incentive_schemes
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table hrms_employees enable row level security;
drop policy if exists tenant_isolation on hrms_employees;
drop policy if exists rls_shadow on hrms_employees;
create policy tenant_isolation on hrms_employees
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table hrms_field_mappings enable row level security;
drop policy if exists tenant_isolation on hrms_field_mappings;
drop policy if exists rls_shadow on hrms_field_mappings;
create policy tenant_isolation on hrms_field_mappings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table hrms_sync_state enable row level security;
drop policy if exists tenant_isolation on hrms_sync_state;
drop policy if exists rls_shadow on hrms_sync_state;
create policy tenant_isolation on hrms_sync_state
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table inbox_messages enable row level security;
drop policy if exists tenant_isolation on inbox_messages;
drop policy if exists rls_shadow on inbox_messages;
create policy tenant_isolation on inbox_messages
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table integration_credentials enable row level security;
drop policy if exists tenant_isolation on integration_credentials;
drop policy if exists rls_shadow on integration_credentials;
create policy tenant_isolation on integration_credentials
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table interview_confirmations enable row level security;
drop policy if exists tenant_isolation on interview_confirmations;
drop policy if exists rls_shadow on interview_confirmations;
create policy tenant_isolation on interview_confirmations
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table interview_slot_offers enable row level security;
drop policy if exists tenant_isolation on interview_slot_offers;
drop policy if exists rls_shadow on interview_slot_offers;
create policy tenant_isolation on interview_slot_offers
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table interview_transcripts enable row level security;
drop policy if exists tenant_isolation on interview_transcripts;
drop policy if exists rls_shadow on interview_transcripts;
create policy tenant_isolation on interview_transcripts
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table interviews enable row level security;
drop policy if exists tenant_isolation on interviews;
drop policy if exists rls_shadow on interviews;
create policy tenant_isolation on interviews
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table jd_import_items enable row level security;
drop policy if exists tenant_isolation on jd_import_items;
drop policy if exists rls_shadow on jd_import_items;
create policy tenant_isolation on jd_import_items
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table jd_requirement_profiles enable row level security;
drop policy if exists tenant_isolation on jd_requirement_profiles;
drop policy if exists rls_shadow on jd_requirement_profiles;
create policy tenant_isolation on jd_requirement_profiles
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table job_descriptions enable row level security;
drop policy if exists tenant_isolation on job_descriptions;
drop policy if exists rls_shadow on job_descriptions;
create policy tenant_isolation on job_descriptions
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table job_index_notifications enable row level security;
drop policy if exists tenant_isolation on job_index_notifications;
drop policy if exists rls_shadow on job_index_notifications;
create policy tenant_isolation on job_index_notifications
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table master_items enable row level security;
drop policy if exists tenant_isolation on master_items;
drop policy if exists rls_shadow on master_items;
create policy tenant_isolation on master_items
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table match_scores enable row level security;
drop policy if exists tenant_isolation on match_scores;
drop policy if exists rls_shadow on match_scores;
create policy tenant_isolation on match_scores
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table member_interviewer_profiles enable row level security;
drop policy if exists tenant_isolation on member_interviewer_profiles;
drop policy if exists rls_shadow on member_interviewer_profiles;
create policy tenant_isolation on member_interviewer_profiles
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table notification_states enable row level security;
drop policy if exists tenant_isolation on notification_states;
drop policy if exists rls_shadow on notification_states;
create policy tenant_isolation on notification_states
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table offer_negotiations enable row level security;
drop policy if exists tenant_isolation on offer_negotiations;
drop policy if exists rls_shadow on offer_negotiations;
create policy tenant_isolation on offer_negotiations
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table offers enable row level security;
drop policy if exists tenant_isolation on offers;
drop policy if exists rls_shadow on offers;
create policy tenant_isolation on offers
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table onboarding_declarations enable row level security;
drop policy if exists tenant_isolation on onboarding_declarations;
drop policy if exists rls_shadow on onboarding_declarations;
create policy tenant_isolation on onboarding_declarations
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table onboarding_documents enable row level security;
drop policy if exists tenant_isolation on onboarding_documents;
drop policy if exists rls_shadow on onboarding_documents;
create policy tenant_isolation on onboarding_documents
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table ontology_snapshots enable row level security;
drop policy if exists tenant_isolation on ontology_snapshots;
drop policy if exists rls_shadow on ontology_snapshots;
create policy tenant_isolation on ontology_snapshots
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table org_agent_grants enable row level security;
drop policy if exists tenant_isolation on org_agent_grants;
drop policy if exists rls_shadow on org_agent_grants;
create policy tenant_isolation on org_agent_grants
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table org_agreements enable row level security;
drop policy if exists tenant_isolation on org_agreements;
drop policy if exists rls_shadow on org_agreements;
create policy tenant_isolation on org_agreements
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table org_context_sources enable row level security;
drop policy if exists tenant_isolation on org_context_sources;
drop policy if exists rls_shadow on org_context_sources;
create policy tenant_isolation on org_context_sources
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table org_insight_builds enable row level security;
drop policy if exists tenant_isolation on org_insight_builds;
drop policy if exists rls_shadow on org_insight_builds;
create policy tenant_isolation on org_insight_builds
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table org_job_distribution enable row level security;
drop policy if exists tenant_isolation on org_job_distribution;
drop policy if exists rls_shadow on org_job_distribution;
create policy tenant_isolation on org_job_distribution
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table org_linkedin_connections enable row level security;
drop policy if exists tenant_isolation on org_linkedin_connections;
drop policy if exists rls_shadow on org_linkedin_connections;
create policy tenant_isolation on org_linkedin_connections
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table org_members enable row level security;
drop policy if exists tenant_isolation on org_members;
drop policy if exists rls_shadow on org_members;
create policy tenant_isolation on org_members
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table org_profile_versions enable row level security;
drop policy if exists tenant_isolation on org_profile_versions;
drop policy if exists rls_shadow on org_profile_versions;
create policy tenant_isolation on org_profile_versions
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table org_profiles enable row level security;
drop policy if exists tenant_isolation on org_profiles;
drop policy if exists rls_shadow on org_profiles;
create policy tenant_isolation on org_profiles
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table org_workflow_profiles enable row level security;
drop policy if exists tenant_isolation on org_workflow_profiles;
drop policy if exists rls_shadow on org_workflow_profiles;
create policy tenant_isolation on org_workflow_profiles
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table panel_agent_settings enable row level security;
drop policy if exists tenant_isolation on panel_agent_settings;
drop policy if exists rls_shadow on panel_agent_settings;
create policy tenant_isolation on panel_agent_settings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table panel_assessments enable row level security;
drop policy if exists tenant_isolation on panel_assessments;
drop policy if exists rls_shadow on panel_assessments;
create policy tenant_isolation on panel_assessments
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table panelist_scorecard_links enable row level security;
drop policy if exists tenant_isolation on panelist_scorecard_links;
drop policy if exists rls_shadow on panelist_scorecard_links;
create policy tenant_isolation on panelist_scorecard_links
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table panelists enable row level security;
drop policy if exists tenant_isolation on panelists;
drop policy if exists rls_shadow on panelists;
create policy tenant_isolation on panelists
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table pay_convention_drafts enable row level security;
drop policy if exists tenant_isolation on pay_convention_drafts;
drop policy if exists rls_shadow on pay_convention_drafts;
create policy tenant_isolation on pay_convention_drafts
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table pay_figures enable row level security;
drop policy if exists tenant_isolation on pay_figures;
drop policy if exists rls_shadow on pay_figures;
create policy tenant_isolation on pay_figures
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table pay_zones enable row level security;
drop policy if exists tenant_isolation on pay_zones;
drop policy if exists rls_shadow on pay_zones;
create policy tenant_isolation on pay_zones
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table phone_screening_settings enable row level security;
drop policy if exists tenant_isolation on phone_screening_settings;
drop policy if exists rls_shadow on phone_screening_settings;
create policy tenant_isolation on phone_screening_settings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table plan_change_proposals enable row level security;
drop policy if exists tenant_isolation on plan_change_proposals;
drop policy if exists rls_shadow on plan_change_proposals;
create policy tenant_isolation on plan_change_proposals
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table policy_briefings enable row level security;
drop policy if exists tenant_isolation on policy_briefings;
drop policy if exists rls_shadow on policy_briefings;
create policy tenant_isolation on policy_briefings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table policy_findings enable row level security;
drop policy if exists tenant_isolation on policy_findings;
drop policy if exists rls_shadow on policy_findings;
create policy tenant_isolation on policy_findings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table policy_reads enable row level security;
drop policy if exists tenant_isolation on policy_reads;
drop policy if exists rls_shadow on policy_reads;
create policy tenant_isolation on policy_reads
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table policy_sources enable row level security;
drop policy if exists tenant_isolation on policy_sources;
drop policy if exists rls_shadow on policy_sources;
create policy tenant_isolation on policy_sources
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table pooling_regions enable row level security;
drop policy if exists tenant_isolation on pooling_regions;
drop policy if exists rls_shadow on pooling_regions;
create policy tenant_isolation on pooling_regions
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table profile_match_runs enable row level security;
drop policy if exists tenant_isolation on profile_match_runs;
drop policy if exists rls_shadow on profile_match_runs;
create policy tenant_isolation on profile_match_runs
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table profile_match_scores enable row level security;
drop policy if exists tenant_isolation on profile_match_scores;
drop policy if exists rls_shadow on profile_match_scores;
create policy tenant_isolation on profile_match_scores
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table requirement_concepts enable row level security;
drop policy if exists tenant_isolation on requirement_concepts;
drop policy if exists rls_shadow on requirement_concepts;
create policy tenant_isolation on requirement_concepts
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table requisition_board_postings enable row level security;
drop policy if exists tenant_isolation on requisition_board_postings;
drop policy if exists rls_shadow on requisition_board_postings;
create policy tenant_isolation on requisition_board_postings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table requisitions enable row level security;
drop policy if exists tenant_isolation on requisitions;
drop policy if exists rls_shadow on requisitions;
create policy tenant_isolation on requisitions
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table role_panels enable row level security;
drop policy if exists tenant_isolation on role_panels;
drop policy if exists rls_shadow on role_panels;
create policy tenant_isolation on role_panels
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table round_negotiations enable row level security;
drop policy if exists tenant_isolation on round_negotiations;
drop policy if exists rls_shadow on round_negotiations;
create policy tenant_isolation on round_negotiations
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table round_substitutes enable row level security;
drop policy if exists tenant_isolation on round_substitutes;
drop policy if exists rls_shadow on round_substitutes;
create policy tenant_isolation on round_substitutes
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table salary_benchmarks enable row level security;
drop policy if exists tenant_isolation on salary_benchmarks;
drop policy if exists rls_shadow on salary_benchmarks;
create policy tenant_isolation on salary_benchmarks
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table scorecard_chases enable row level security;
drop policy if exists tenant_isolation on scorecard_chases;
drop policy if exists rls_shadow on scorecard_chases;
create policy tenant_isolation on scorecard_chases
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table screening_calls enable row level security;
drop policy if exists tenant_isolation on screening_calls;
drop policy if exists rls_shadow on screening_calls;
create policy tenant_isolation on screening_calls
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table screening_kits enable row level security;
drop policy if exists tenant_isolation on screening_kits;
drop policy if exists rls_shadow on screening_kits;
create policy tenant_isolation on screening_kits
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table screening_prep_jobs enable row level security;
drop policy if exists tenant_isolation on screening_prep_jobs;
drop policy if exists rls_shadow on screening_prep_jobs;
create policy tenant_isolation on screening_prep_jobs
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table screening_runs enable row level security;
drop policy if exists tenant_isolation on screening_runs;
drop policy if exists rls_shadow on screening_runs;
create policy tenant_isolation on screening_runs
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table sector_taxonomy_terms enable row level security;
drop policy if exists tenant_isolation on sector_taxonomy_terms;
drop policy if exists rls_shadow on sector_taxonomy_terms;
create policy tenant_isolation on sector_taxonomy_terms
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid or org_id is null)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table skill_edges enable row level security;
drop policy if exists tenant_isolation on skill_edges;
drop policy if exists rls_shadow on skill_edges;
create policy tenant_isolation on skill_edges
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table skill_evidence enable row level security;
drop policy if exists tenant_isolation on skill_evidence;
drop policy if exists rls_shadow on skill_evidence;
create policy tenant_isolation on skill_evidence
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table skill_nodes enable row level security;
drop policy if exists tenant_isolation on skill_nodes;
drop policy if exists rls_shadow on skill_nodes;
create policy tenant_isolation on skill_nodes
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table social_profiles enable row level security;
drop policy if exists tenant_isolation on social_profiles;
drop policy if exists rls_shadow on social_profiles;
create policy tenant_isolation on social_profiles
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table source_integrations enable row level security;
drop policy if exists tenant_isolation on source_integrations;
drop policy if exists rls_shadow on source_integrations;
create policy tenant_isolation on source_integrations
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table stage_events enable row level security;
drop policy if exists tenant_isolation on stage_events;
drop policy if exists rls_shadow on stage_events;
create policy tenant_isolation on stage_events
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table studio_agent_grants enable row level security;
drop policy if exists tenant_isolation on studio_agent_grants;
drop policy if exists rls_shadow on studio_agent_grants;
create policy tenant_isolation on studio_agent_grants
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table talent_request_suggestions enable row level security;
drop policy if exists tenant_isolation on talent_request_suggestions;
drop policy if exists rls_shadow on talent_request_suggestions;
create policy tenant_isolation on talent_request_suggestions
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table talent_requests enable row level security;
drop policy if exists tenant_isolation on talent_requests;
drop policy if exists rls_shadow on talent_requests;
create policy tenant_isolation on talent_requests
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table term_concept_links enable row level security;
drop policy if exists tenant_isolation on term_concept_links;
drop policy if exists rls_shadow on term_concept_links;
create policy tenant_isolation on term_concept_links
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid or org_id is null)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table term_vectors enable row level security;
drop policy if exists tenant_isolation on term_vectors;
drop policy if exists rls_shadow on term_vectors;
create policy tenant_isolation on term_vectors
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid or org_id is null)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table thesaurus_concepts enable row level security;
drop policy if exists tenant_isolation on thesaurus_concepts;
drop policy if exists rls_shadow on thesaurus_concepts;
create policy tenant_isolation on thesaurus_concepts
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid or org_id is null)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table thesaurus_documents enable row level security;
drop policy if exists tenant_isolation on thesaurus_documents;
drop policy if exists rls_shadow on thesaurus_documents;
create policy tenant_isolation on thesaurus_documents
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table thesaurus_labels enable row level security;
drop policy if exists tenant_isolation on thesaurus_labels;
drop policy if exists rls_shadow on thesaurus_labels;
create policy tenant_isolation on thesaurus_labels
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid or org_id is null)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table thesaurus_relations enable row level security;
drop policy if exists tenant_isolation on thesaurus_relations;
drop policy if exists rls_shadow on thesaurus_relations;
create policy tenant_isolation on thesaurus_relations
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid or org_id is null)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table training_feedback enable row level security;
drop policy if exists tenant_isolation on training_feedback;
drop policy if exists rls_shadow on training_feedback;
create policy tenant_isolation on training_feedback
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table training_inferences enable row level security;
drop policy if exists tenant_isolation on training_inferences;
drop policy if exists rls_shadow on training_inferences;
create policy tenant_isolation on training_inferences
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table training_settings enable row level security;
drop policy if exists tenant_isolation on training_settings;
drop policy if exists rls_shadow on training_settings;
create policy tenant_isolation on training_settings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table user_roles enable row level security;
drop policy if exists tenant_isolation on user_roles;
drop policy if exists rls_shadow on user_roles;
create policy tenant_isolation on user_roles
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table workflow_api_keys enable row level security;
drop policy if exists tenant_isolation on workflow_api_keys;
drop policy if exists rls_shadow on workflow_api_keys;
create policy tenant_isolation on workflow_api_keys
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table workflow_runs enable row level security;
drop policy if exists tenant_isolation on workflow_runs;
drop policy if exists rls_shadow on workflow_runs;
create policy tenant_isolation on workflow_runs
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- org_pool_shares names two organisations (no org_id column).
alter table org_pool_shares enable row level security;
drop policy if exists tenant_isolation on org_pool_shares;
create policy tenant_isolation on org_pool_shares
  using (owner_org = nullif(current_setting('app.org_id', true), '')::uuid or partner_org = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (owner_org = nullif(current_setting('app.org_id', true), '')::uuid or partner_org = nullif(current_setting('app.org_id', true), '')::uuid);
