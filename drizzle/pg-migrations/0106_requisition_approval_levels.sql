
-- Agent mode: a published agent workflow may set the approval levels of the
-- requisitions it raises (null = the organisation's setting).
alter table requisitions add column if not exists approval_levels smallint;
do $$ begin
  alter table requisitions add constraint requisitions_approval_levels_check
    check (approval_levels is null or approval_levels in (1, 3));
exception when duplicate_object then null; end $$;
