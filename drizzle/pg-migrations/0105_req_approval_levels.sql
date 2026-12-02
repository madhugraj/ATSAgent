-- Requisition approval levels per organisation.
-- 3 (default) = department head -> HR head -> CBO; 1 = the department head's
-- approval is final and a JD for an approved requisition needs no separate review.
-- Additive and idempotent. Roll: node scripts/migrate-pg.mjs
alter table organizations add column if not exists req_approval_levels smallint not null default 3;
do $$ begin
  alter table organizations add constraint organizations_req_approval_levels_check
    check (req_approval_levels in (1, 3));
exception when duplicate_object then null; end $$;

