-- Run via supabase test db against the disposable LOCAL stack, after migrations.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(8);
select ok((select count(*)=8 and bool_and(relrowsecurity and relforcerowsecurity)
 from pg_class where relnamespace='public'::regnamespace and relname in
 ('learners','learner_access','devices','attempts','responses','attempt_checkpoints','migration_imports','sync_operations')), 'All 8 tables have forced RLS');
select ok(not exists(select 1 from unnest(array['learners','learner_access','devices','attempts','responses','attempt_checkpoints','migration_imports','sync_operations']) t,
 unnest(array['anon','authenticated']) r, unnest(array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
 where has_table_privilege(r,'public.'||t,p)), 'No direct API write privileges');
select ok(not has_function_privilege('anon','public.accept_sync_operation(text)','EXECUTE')
 and has_function_privilege('authenticated','public.accept_sync_operation(text)','EXECUTE')
 and not has_function_privilege('authenticated','hsk_private.responses(jsonb)','EXECUTE'), 'Only authenticated can execute public RPC; helper private');
select ok((select count(*)=3 and bool_and(proconfig is not null and array_to_string(proconfig,',') ~ 'search_path=(""|)$')
 from pg_proc where oid in ('public.accept_sync_operation(text)'::regprocedure,'hsk_private.responses(jsonb)'::regprocedure,'hsk_private.request_user_id()'::regprocedure)), 'Pinned empty function search_path');
select ok((select not rolcanlogin and not rolsuper and not rolbypassrls from pg_roles where rolname='hsk_rpc_owner')
 and not pg_has_role('authenticated','hsk_rpc_owner','MEMBER') and not pg_has_role('anon','hsk_rpc_owner','MEMBER')
 and not has_table_privilege('hsk_rpc_owner','public.responses','UPDATE')
 and not has_table_privilege('hsk_rpc_owner','public.sync_operations','DELETE'), 'Non-login RPC owner and append-only result privileges');
select ok(not exists(select 1 from pg_policy where polrelid in
 ('public.learners'::regclass,'public.learner_access'::regclass,'public.devices'::regclass,'public.attempts'::regclass,
 'public.responses'::regclass,'public.attempt_checkpoints'::regclass,'public.migration_imports'::regclass,'public.sync_operations'::regclass)
 and polcmd<>'r' and (0=any(polroles) or 'authenticated'::regrole=any(polroles) or 'anon'::regrole=any(polroles))), 'No public API write policies');
select ok(not exists(select 1 from pg_depend d join pg_rewrite w on d.objid=w.oid join pg_class v on w.ev_class=v.oid
 where v.relkind in ('v','m') and v.relnamespace='public'::regnamespace and d.refobjid in
 ('public.attempts'::regclass,'public.responses'::regclass,'public.attempt_checkpoints'::regclass)), 'No result views bypassing RLS');
select ok(has_function_privilege('hsk_rpc_owner','hsk_private.request_user_id()','EXECUTE')
 and not has_function_privilege('authenticated','hsk_private.request_user_id()','EXECUTE')
 and not has_function_privilege('anon','hsk_private.request_user_id()','EXECUTE')
 and not has_function_privilege('service_role','hsk_private.request_user_id()','EXECUTE'), 'Only RPC owner can call private auth.uid bridge');
select * from finish();
rollback;
