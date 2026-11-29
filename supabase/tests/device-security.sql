begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(4);
select ok(
 (select prosecdef and proowner = 'hsk_rpc_owner'::regrole and
         array_to_string(proconfig, ',') ~ 'search_path=(""|)$'
  from pg_proc where oid = 'public.register_student_device(uuid)'::regprocedure),
 'Device enrollment uses the restricted owner and fixed search_path'
);
select ok(
 has_function_privilege('authenticated', 'public.register_student_device(uuid)', 'EXECUTE')
 and not has_function_privilege('anon', 'public.register_student_device(uuid)', 'EXECUTE')
 and not has_function_privilege('service_role', 'public.register_student_device(uuid)', 'EXECUTE'),
 'Only the authenticated API role can execute enrollment'
);
select ok(
 (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.devices'::regclass)
 and not has_table_privilege('authenticated','public.devices','INSERT')
 and not has_table_privilege('authenticated','public.devices','UPDATE')
 and not has_table_privilege('authenticated','public.devices','DELETE'),
 'Devices keep forced RLS and no direct client writes'
);
select ok(
 has_table_privilege('hsk_rpc_owner','public.devices','INSERT')
 and not has_table_privilege('hsk_rpc_owner','public.learner_access','INSERT')
 and not has_schema_privilege('hsk_rpc_owner','public','CREATE'),
 'Enrollment gives the RPC owner no account provisioning or DDL privilege'
);
select * from finish();
rollback;
