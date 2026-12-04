-- Per-organisation agent grants: an organisation may run a stock agent only
-- when the platform granted it (or a workflow granted to it uses it, or it is
-- Aditi, which is always available). Idempotent.
create table if not exists public.org_agent_grants (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  agent_type text not null,
  granted_by uuid references public.users(id) on delete set null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references public.users(id) on delete set null
);
create unique index if not exists org_agent_grants_live_key
  on public.org_agent_grants (org_id, agent_type) where revoked_at is null;
create index if not exists org_agent_grants_org_idx on public.org_agent_grants (org_id);

-- Nothing that runs today stops: every agent an organisation has switched on
-- is granted to it (studio agents keep their own grants; '*' is the pause).
insert into public.org_agent_grants (org_id, agent_type)
select distinct p.org_id, p.agent_type
from public.agent_policies p
where p.enabled = true
  and p.agent_type <> '*'
  and p.agent_type not like 'studio:%'
  and not exists (
    select 1 from public.org_agent_grants g
    where g.org_id = p.org_id and g.agent_type = p.agent_type and g.revoked_at is null
  );

-- Phone calls are switched on in phone_screening_settings, not agent_policies:
-- grant the call agent for every kind of call an organisation places today.
insert into public.org_agent_grants (org_id, agent_type)
select s.org_id, t.agent_type
from public.phone_screening_settings s
cross join lateral (values
  ('screening_call', s.enabled),
  ('scheduling_call', s.enabled and s.scheduling_enabled),
  ('confirmation_call', s.enabled and s.scheduling_enabled),
  ('panel_check_call', s.enabled and s.scheduling_enabled),
  ('negotiation_call', s.enabled and s.negotiation_enabled)
) as t(agent_type, on_)
where t.on_
  and not exists (
    select 1 from public.org_agent_grants g
    where g.org_id = s.org_id and g.agent_type = t.agent_type and g.revoked_at is null
  );

-- Every existing organisation is enforced from now on: Aditi's grant (always
-- available anyway) marks it. Organisations with no grant row at all keep the
-- pre-grant behaviour (agent eval sandboxes).
insert into public.org_agent_grants (org_id, agent_type)
select o.id, 'copilot'
from public.organizations o
where not exists (
  select 1 from public.org_agent_grants g
  where g.org_id = o.id and g.agent_type = 'copilot' and g.revoked_at is null
);
