-- Round negotiations (docs/round-negotiation-plan.md, N1): one live record per
-- candidate round (application + level) saying where closing its time stands —
-- what is proposed, who has agreed, how committed it is, the next step and its
-- deadline, and a timeline. Derived from offers, confirmations, bookings and
-- calls by refreshNegotiation (src/lib/round-negotiation.server.ts); it never
-- drives behaviour in N1. Idempotent.

create table if not exists round_negotiations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  level integer not null,
  status text not null default 'seeking',
  commitment integer not null default 0,
  proposed jsonb not null default '[]'::jsonb,
  panel jsonb not null default '[]'::jsonb,
  candidate jsonb not null default '{}'::jsonb,
  offer_id uuid references interview_slot_offers(id) on delete set null,
  interview_id uuid references interviews(id) on delete set null,
  scheduled_at timestamptz,
  next_step text,
  next_step_due timestamptz,
  target_by timestamptz,
  owner_email text,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  history jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create unique index if not exists round_negotiations_round_key
  on round_negotiations (org_id, application_id, level);
create index if not exists round_negotiations_open_idx
  on round_negotiations (org_id, next_step_due) where closed_at is null;
