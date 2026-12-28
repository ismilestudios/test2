-- v2.20. Dedicated Scheduler project only. Run preflight first.
-- EDIT reviewed_emails below: include every EXISTING active employee you trust,
-- including at least one current Admin. Leave out unfamiliar accounts.
-- Existing inactive accounts remain disabled. Omitted active accounts become pending.
-- Atomic migration; aborts if the list is not reviewed or no admin would remain.
begin;
lock table public.app_users in access exclusive mode;
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='app_users' and column_name='approval_status') then
    raise exception 'v2.20 approval migration already installed; do not rerun';
  end if;
end; $$;
alter table public.app_users add column auth_user_id uuid unique references auth.users(id) on delete set null,
  add column approval_status text not null default 'pending' check (approval_status in ('pending','approved','denied','disabled'));
alter table public.app_users alter column active set default false;
-- Do not use email claims for ongoing authorization. Bind existing records once.
update public.app_users a set auth_user_id=u.id from auth.users u where lower(a.email)=lower(u.email);
do $$
declare
  reviewed_emails text[] := array['REPLACE_WITH_REVIEWED_EMAILS']; -- e.g. array['first@example.com','second@example.com']
begin
  if 'REPLACE_WITH_REVIEWED_EMAILS'=any(reviewed_emails) or cardinality(reviewed_emails)=0 then
    raise exception 'Review existing users and edit reviewed_emails before running this migration';
  end if;
  if exists (select 1 from unnest(reviewed_emails) e where not exists (select 1 from public.app_users a where lower(a.email)=lower(e) and a.active and a.auth_user_id is not null)) then
    raise exception 'An approved email does not match an active existing Auth account; check reviewed_emails';
  end if;
  if not exists (select 1 from public.app_users a where a.role='admin' and a.active and a.auth_user_id is not null and lower(a.email) in (select lower(e) from unnest(reviewed_emails) e)) then
    raise exception 'At least one existing active Admin must be explicitly approved';
  end if;
  update public.app_users a set approval_status=case when not a.active then 'disabled' when a.auth_user_id is not null and lower(a.email) in (select lower(e) from unnest(reviewed_emails) e) then 'approved' else 'pending' end;
  update public.app_users set active=(approval_status='approved');
end; $$;
-- Auth users previously missing from the app list start pending as well.
insert into public.app_users (name,email,role,active,approval_status,auth_user_id,created_at,updated_at)
select coalesce(nullif(u.raw_user_meta_data->>'full_name',''),split_part(u.email,'@',1)),lower(u.email),'assistant',false,'pending',u.id,coalesce(u.created_at,now()),now()
from auth.users u where u.email is not null and not exists (select 1 from public.app_users a where a.auth_user_id=u.id)
on conflict (email) do nothing;
alter table public.app_users add constraint scheduler_approval_consistency check (active = (approval_status='approved'));

create or replace function public.sync_auth_user_to_app_users() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.email is not null then
    insert into public.app_users (name,email,role,active,approval_status,auth_user_id,created_at,updated_at)
    values (coalesce(nullif(new.raw_user_meta_data->>'full_name',''),split_part(new.email,'@',1)),lower(new.email),'assistant',false,'pending',new.id,coalesce(new.created_at,now()),now())
    on conflict (email) do update set auth_user_id=excluded.auth_user_id, role='assistant', active=false, approval_status='pending', updated_at=now()
    where public.app_users.auth_user_id is null;
  end if;
  return new;
end; $$;
drop trigger if exists sync_auth_user_to_app_users_on_signup on auth.users;
create trigger sync_auth_user_to_app_users_on_signup after insert on auth.users for each row execute function public.sync_auth_user_to_app_users();

create or replace function public.scheduler_access_allowed() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.app_users a where a.auth_user_id=(select auth.uid()) and a.active and a.approval_status='approved')
$$;
create or replace function public.scheduler_is_admin() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.app_users a where a.auth_user_id=(select auth.uid()) and a.active and a.approval_status='approved' and a.role='admin')
$$;
create or replace function public.scheduler_my_access() returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce((select jsonb_build_object('status',a.approval_status,'role',a.role,'active',a.active) from public.app_users a where a.auth_user_id=(select auth.uid())),jsonb_build_object('status','pending','active',false))
$$;
-- Only this RPC may modify account roles/status from the client.
create or replace function public.scheduler_admin_update_user(p_id uuid,p_role text default null,p_action text default null) returns void
language plpgsql security definer set search_path='' as $$
declare target public.app_users%rowtype;
begin
  perform pg_advisory_xact_lock(2202026);
  if not public.scheduler_is_admin() then raise exception 'Admin approval required' using errcode='42501'; end if;
  select * into target from public.app_users where id=p_id for update;
  if not found then raise exception 'User not found'; end if;
  if target.auth_user_id=auth.uid() then raise exception 'You cannot change your own access or role'; end if;
  if p_role is not null and p_role not in ('admin','photographer','assistant') then raise exception 'Invalid role'; end if;
  if p_action is not null and p_action not in ('approve','deny','disable','enable') then raise exception 'Invalid action'; end if;
  if p_action in ('approve','enable') and target.auth_user_id is null then raise exception 'User must register first'; end if;
  if p_action='enable' and target.approval_status<>'disabled' then raise exception 'Use explicit approval for pending/denied accounts'; end if;
  if p_action='disable' and target.approval_status<>'approved' then raise exception 'Only approved accounts can be disabled'; end if;
  update public.app_users set role=coalesce(p_role,role),
    approval_status=case p_action when 'approve' then 'approved' when 'enable' then 'approved' when 'deny' then 'denied' when 'disable' then 'disabled' else approval_status end,
    active=case when p_action in ('approve','enable') then true when p_action in ('deny','disable') then false else active end,
    updated_at=now() where id=p_id;
end; $$;
-- Replace legacy self-touch email lookup with immutable account identity.
create or replace function public.touch_scheduler_last_active() returns timestamptz
language plpgsql security definer set search_path='' as $$
declare active_at timestamptz:=now();
begin
  if not public.scheduler_access_allowed() then raise exception 'Scheduler access denied' using errcode='42501'; end if;
  update public.app_users set last_active_at=active_at where auth_user_id=auth.uid() and active and approval_status='approved';
  return active_at;
end; $$;
revoke all on function public.scheduler_access_allowed(), public.scheduler_is_admin(), public.scheduler_my_access(), public.scheduler_admin_update_user(uuid,text,text), public.touch_scheduler_last_active() from public,anon,authenticated;
grant execute on function public.scheduler_access_allowed() to anon,authenticated;
grant execute on function public.scheduler_is_admin(),public.scheduler_my_access(),public.scheduler_admin_update_user(uuid,text,text),public.touch_scheduler_last_active() to authenticated;
-- Trigger functions are not callable as RPCs.
revoke execute on function public.sync_auth_user_to_app_users() from public,anon,authenticated;

-- Guard the legacy role helper if installed, preserving its existing approved-user semantics.
do $$ begin
  if to_regprocedure('public.current_user_role()') is not null and to_regclass('public.profiles') is not null then
    execute $fn$create or replace function public.current_user_role() returns text
      language sql stable security definer set search_path='' as $body$
        select p.role from public.profiles p where p.id=auth.uid() and public.scheduler_access_allowed()
      $body$ $fn$;
  end if;
end; $$;

-- Account list: approved admins can see all; each user can see only their own row.
-- Remove old permissive policies; a restrictive guard prevents any overlooked grants.
alter table public.app_users enable row level security;
do $$ declare p record; begin
  for p in select policyname from pg_policies where schemaname='public' and tablename='app_users' loop
    execute format('drop policy %I on public.app_users',p.policyname);
  end loop;
end; $$;
revoke all on public.app_users from public,anon,authenticated;
grant select on public.app_users to authenticated;
create policy scheduler_account_read on public.app_users for select to authenticated using (auth_user_id=(select auth.uid()) or (select public.scheduler_is_admin()));
-- Restrictive policies are ANDed with legacy permissive policies. Preserve approved
-- employees' existing access rules; deny unapproved users on all public tables,
-- including any manual backup tables in this dedicated Scheduler project.
do $$ declare t record; begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and c.relname<>'app_users' loop
    execute format('alter table public.%I enable row level security',t.relname);
    execute format('create policy scheduler_approved_only on public.%I as restrictive for all to public using ((select public.scheduler_access_allowed())) with check ((select public.scheduler_access_allowed()))',t.relname);
  end loop;
  -- No public view/materialized view is used by Scheduler. Deny direct browser access
  -- to those surfaces because owner-rights views can bypass underlying RLS.
  for t in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('v','m') loop
    execute format('revoke select on public.%I from public,anon,authenticated',t.relname);
  end loop;
end; $$;
-- Protect private reference images even if an older permissive Storage policy remains.
update storage.buckets set public=false where id='school-reference-images';
create policy scheduler_reference_images_approved_only on storage.objects as restrictive for all to public
using (bucket_id <> 'school-reference-images' or (select public.scheduler_access_allowed()))
with check (bucket_id <> 'school-reference-images' or (select public.scheduler_access_allowed()));
-- Do not silently alter unknown live RPCs. If a callable SECURITY DEFINER
-- function is not in the source audit, abort the entire migration for review.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as signature,p.proname,p.prorettype from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef and p.proname not in ('scheduler_access_allowed','scheduler_is_admin','scheduler_my_access','scheduler_admin_update_user','touch_scheduler_last_active','current_user_role') loop
    if f.prorettype='pg_catalog.trigger'::regtype then
      execute format('revoke execute on function %s from public,anon,authenticated',f.signature);
    elsif has_function_privilege('authenticated',f.signature::oid,'EXECUTE') or has_function_privilege('anon',f.signature::oid,'EXECUTE') then
      raise exception 'Unreviewed callable SECURITY DEFINER function: %. Stop and review this RPC before installing v2.20.',f.signature;
    end if;
  end loop;
end; $$;
commit;
