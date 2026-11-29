begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(4);
select ok((select count(*)=2 and bool_and(not prosecdef and array_to_string(proconfig,',') ~ 'search_path=(""|)$')
 from pg_proc where oid in ('public.parent_dashboard(uuid,integer,integer,integer)'::regprocedure,'public.parent_attempt_detail(uuid,uuid)'::regprocedure)), 'Parent functions invoker with fixed search_path');
select ok(has_function_privilege('authenticated','public.parent_dashboard(uuid,integer,integer,integer)','EXECUTE') and has_function_privilege('authenticated','public.parent_attempt_detail(uuid,uuid)','EXECUTE')
 and not has_function_privilege('anon','public.parent_dashboard(uuid,integer,integer,integer)','EXECUTE') and not has_function_privilege('anon','public.parent_attempt_detail(uuid,uuid)','EXECUTE'), 'Only authenticated may call parent reader functions');
select ok(not exists(select 1 from unnest(array['attempts','responses','attempt_checkpoints','sync_operations','migration_imports','migration_import_items']) t,
 unnest(array['INSERT','UPDATE','DELETE','TRUNCATE']) p where has_table_privilege('authenticated','public.'||t,p)), 'Dashboard does not grant writes');
select ok((select bool_and(relrowsecurity and relforcerowsecurity) from pg_class where oid in
 ('public.learner_access'::regclass,'public.attempts'::regclass,'public.responses'::regclass,'public.attempt_checkpoints'::regclass,'public.sync_operations'::regclass)), 'Dashboard tables still force RLS');
select * from finish();
rollback;
