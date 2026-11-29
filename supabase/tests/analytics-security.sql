begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(3);
select ok((select not prosecdef and provolatile='s' and array_to_string(proconfig,',') ~ 'search_path=(""|)$' from pg_proc where oid='public.parent_analytics_page(uuid,integer,integer,integer)'::regprocedure), 'Analytics is stable invoker with empty search_path');
select ok(has_function_privilege('authenticated','public.parent_analytics_page(uuid,integer,integer,integer)','EXECUTE') and not has_function_privilege('anon','public.parent_analytics_page(uuid,integer,integer,integer)','EXECUTE'), 'Analytics execution authenticated only');
select ok(not exists(select 1 from unnest(array['attempts','responses','attempt_checkpoints','sync_operations','migration_imports','migration_import_items']) t,unnest(array['INSERT','UPDATE','DELETE','TRUNCATE']) p where has_table_privilege('authenticated','public.'||t,p)), 'Analytics grants no learning writes');
select * from finish();
rollback;
