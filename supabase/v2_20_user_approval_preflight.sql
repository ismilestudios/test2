-- READ ONLY. Run first, review every existing account. Do not approve unfamiliar emails.
select au.name, au.email, au.role, au.active, au.last_active_at,
       u.id as auth_user_id, u.email_confirmed_at
from public.app_users au full join auth.users u on lower(au.email) = lower(u.email)
order by au.active desc nulls last, coalesce(au.email,u.email);
-- Review public data surfaces and callable SECURITY DEFINER functions; the ZIP cannot prove live schema.
select schemaname, tablename, policyname, permissive, roles, cmd from pg_policies
where schemaname in ('public','storage') order by schemaname,tablename,policyname;
select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as args,
       has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_execute,
       has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.prosecdef order by p.proname;
