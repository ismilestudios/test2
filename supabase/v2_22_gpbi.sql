begin;
-- Requires the approved, active Admin predicate installed by v2.20.
create table public.gpbi_workspace (
  singleton boolean primary key default true check(singleton),
  revision uuid not null default gen_random_uuid(),
  snapshot jsonb not null check (jsonb_typeof(snapshot)='object' and
    snapshot @> '{"version":3,"sample":false}' and snapshot ? 'rows' and jsonb_typeof(snapshot->'rows')='array'),
  previous_import jsonb,
  updated_by uuid not null,
  updated_at timestamptz not null default now()
);
alter table public.gpbi_workspace enable row level security;
revoke all on public.gpbi_workspace from public,anon,authenticated;
grant select on public.gpbi_workspace to authenticated;
create policy gpbi_read on public.gpbi_workspace for select to authenticated using ((select public.scheduler_is_admin()));
create function public.gpbi_save(expected uuid, payload jsonb, importing boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare next_id uuid := gen_random_uuid();
begin
 if not public.scheduler_is_admin() or auth.uid() is null then raise exception 'Admin required'; end if;
 if expected is null then
   insert into public.gpbi_workspace(revision,snapshot,updated_by) values(next_id,payload,auth.uid()) on conflict do nothing;
 else
   update public.gpbi_workspace set previous_import=case when importing then snapshot else previous_import end,
    snapshot=payload,revision=next_id,updated_at=now(),updated_by=auth.uid() where revision=expected;
 end if;
 if not found then raise exception 'GPBI conflict' using errcode='PT409'; end if;
 return next_id;
end $$;
revoke all on function public.gpbi_save(uuid,jsonb,boolean) from public,anon;
grant execute on function public.gpbi_save(uuid,jsonb,boolean) to authenticated;
commit;
