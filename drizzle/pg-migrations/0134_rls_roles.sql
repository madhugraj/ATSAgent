-- Row-level security M1 (docs/security/rls-design.md): database roles.
--
--   atsiq_app       tenant work; subject to RLS; DML only
--   atsiq_system    cross-organisation work; BYPASSRLS; DML only
--   atsiq_readonly  support / break-glass; subject to RLS; SELECT only
--
-- Roles are created NOLOGIN; operators grant LOGIN + a password out of band
-- (CNPG managed roles in prod) — no secret lives in a migration. Creating
-- roles needs CREATEROLE (BYPASSRLS needs superuser); when the migrating
-- user lacks it this file only raises a notice, and the grants below apply to
-- whichever roles exist. No policies yet, so nothing changes for the app.
-- Idempotent.

do $$
declare
  can_create boolean;
  is_super boolean;
begin
  select rolcreaterole or rolsuper, rolsuper into can_create, is_super
    from pg_roles where rolname = current_user;

  if not can_create then
    raise notice 'rls roles: % lacks CREATEROLE; create atsiq_app/atsiq_system/atsiq_readonly as an admin (docs/security/rls-design.md)', current_user;
    return;
  end if;

  if not exists (select 1 from pg_roles where rolname = 'atsiq_app') then
    create role atsiq_app nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'atsiq_readonly') then
    create role atsiq_readonly nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'atsiq_system') then
    create role atsiq_system nologin;
  end if;
  if is_super then
    alter role atsiq_system bypassrls;
  else
    raise notice 'rls roles: BYPASSRLS on atsiq_system needs a superuser';
  end if;
end $$;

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
