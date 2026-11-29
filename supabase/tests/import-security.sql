begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(6);
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid='public.migration_import_items'::regclass), 'Import items forced RLS');
select ok(not exists(select 1 from unnest(array['anon','authenticated']) r,unnest(array['INSERT','UPDATE','DELETE','TRUNCATE']) p
 where has_table_privilege(r,'public.migration_import_items',p) or has_table_privilege(r,'public.migration_imports',p)), 'No import table direct writes');
select ok((select bool_and(has_function_privilege('authenticated',f,'EXECUTE') and not has_function_privilege('anon',f,'EXECUTE'))
 from unnest(array['public.begin_migration_import(jsonb)','public.accept_import_operation(jsonb,text)','public.finish_migration_import(jsonb)']) f), 'Import RPC authenticated only');
select ok((select count(*)=3 and bool_and(prosecdef and proowner='hsk_rpc_owner'::regrole and array_to_string(proconfig,',') ~ 'search_path=(""|)$')
 from pg_proc where oid in ('public.begin_migration_import(jsonb)'::regprocedure,'public.accept_import_operation(jsonb,text)'::regprocedure,'public.finish_migration_import(jsonb)'::regprocedure)), 'Import functions locked owner/search_path');
select ok(not has_table_privilege('hsk_rpc_owner','public.responses','UPDATE') and not has_table_privilege('hsk_rpc_owner','public.sync_operations','DELETE')
 and not has_table_privilege('hsk_rpc_owner','public.migration_import_items','DELETE'), 'Import cannot overwrite accepted answers or delete receipt history');
select ok(not has_function_privilege('authenticated','hsk_private.accept_regular_operation(text)','EXECUTE')
 and not has_function_privilege('anon','hsk_private.accept_regular_operation(text)','EXECUTE')
 and not has_schema_privilege('authenticated','hsk_private','USAGE')
 and not has_schema_privilege('hsk_rpc_owner','public','CREATE'), 'Ordinary private receiver is not an API bypass; no CREATE retained');
select * from finish();
rollback;
