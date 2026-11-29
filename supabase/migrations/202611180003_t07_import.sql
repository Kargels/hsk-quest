begin;
alter table public.migration_imports add column manifest jsonb;
alter table public.migration_imports add column verified_at timestamptz;
create table public.migration_import_items (
 import_id uuid not null references public.migration_imports(id), learner_id uuid not null references public.learners(id),
 operation_id uuid not null unique, source text not null, native_id text not null,
 revision bigint not null check(revision>0), payload_hash text not null check(payload_hash ~ '^[a-f0-9]{64}$'),
 operation_hash text not null check(operation_hash ~ '^[a-f0-9]{64}$'),
 canonical_hash text not null check(canonical_hash ~ '^[a-f0-9]{64}$'),
 attempt_id uuid, ack jsonb, verified_at timestamptz,
 primary key(import_id,operation_id),unique(import_id,source,native_id),
 foreign key(attempt_id,learner_id) references public.attempts(id,learner_id)
);
create index migration_items_learner on public.migration_import_items(learner_id,import_id);
create index migration_items_attempt on public.migration_import_items(attempt_id,learner_id);
alter table public.migration_import_items enable row level security;
alter table public.migration_import_items force row level security;
revoke all on public.migration_import_items from public,anon,authenticated;
grant select on public.migration_import_items to authenticated;
grant all on public.migration_import_items to service_role;
create policy linked_read on public.migration_import_items for select to authenticated using(exists(
 select 1 from public.learner_access a where a.learner_id=migration_import_items.learner_id and a.auth_user_id=(select auth.uid())));
grant select,insert,update on public.migration_imports,public.migration_import_items to hsk_rpc_owner;
create policy rpc_owner_read on public.migration_import_items for select to hsk_rpc_owner using(true);
create policy rpc_owner_insert on public.migration_import_items for insert to hsk_rpc_owner with check(true);
create policy rpc_owner_update on public.migration_import_items for update to hsk_rpc_owner using(true) with check(true);
create policy rpc_owner_insert on public.migration_imports for insert to hsk_rpc_owner with check(true);
create policy rpc_owner_update on public.migration_imports for update to hsk_rpc_owner using(true) with check(true);

create function public.begin_migration_import(p_manifest jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
#variable_conflict use_variable
declare uid uuid:=hsk_private.request_user_id(); lid uuid; did uuid; iid uuid; old public.migration_imports%rowtype; item jsonb;
begin
 if uid is null then raise sqlstate 'PT401' using message='Authentication required'; end if;
 if octet_length(p_manifest::text)>2097152 or jsonb_typeof(p_manifest) is distinct from 'object' then raise sqlstate 'PT422' using message='Invalid import manifest'; end if;
 lid:=(p_manifest->>'learner_id')::uuid;did:=(p_manifest->>'source_device_id')::uuid;iid:=(p_manifest->>'id')::uuid;
 if iid is null or lid is null or did is null or jsonb_typeof(p_manifest->'items') is distinct from 'array'
 or p_manifest->>'source_hash' is null or (p_manifest->>'source_hash')!~'^[a-f0-9]{64}$'
 or p_manifest->'source_schema_version' is distinct from '1'::jsonb or jsonb_array_length(p_manifest->'items')>5000 then
  raise sqlstate 'PT422' using message='Invalid import identity';
 end if;
 if not exists(select 1 from public.learner_access where learner_id=lid and auth_user_id=uid and role='student')
 or not exists(select 1 from public.devices where id=did and learner_id=lid and auth_user_id=uid and revoked_at is null) then
  raise sqlstate 'PT403' using message='Student and registered device required';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('hsk-import:'||iid::text,0));
 select * into old from public.migration_imports where id=iid;
 if found then
  if old.learner_id<>lid or old.source_device_id<>did or old.manifest is distinct from p_manifest then raise sqlstate 'PT422' using message='Import ID reused with other manifest'; end if;
  return jsonb_build_object('id',iid,'status',old.status);
 end if;
 insert into public.migration_imports(id,learner_id,source_device_id,source_hash,source_schema_version,status,counts,manifest)
 values(iid,lid,did,p_manifest->>'source_hash',1,'pending',p_manifest->'counts',p_manifest);
 for item in select value from jsonb_array_elements(p_manifest->'items') order by value->>'operation_id' loop
  perform pg_advisory_xact_lock(hashtextextended('hsk-operation:'||(item->>'operation_id'),0));
  if exists(select 1 from public.sync_operations where operation_id=(item->>'operation_id')::uuid) then
   raise sqlstate 'PT422' using message='Operation ID already used by ordinary sync';
  end if;
  if item->>'source' is null or item->>'source' not in ('m01','legacy_daily','legacy_pinyin','legacy_hanzi')
   or item->>'attempt_id' is null or length(item->>'attempt_id') not between 1 and 200 then raise sqlstate 'PT422' using message='Invalid import item'; end if;
  insert into public.migration_import_items(import_id,learner_id,operation_id,source,native_id,revision,payload_hash,canonical_hash,operation_hash)
   values(iid,lid,(item->>'operation_id')::uuid,item->>'source',item->>'attempt_id',(item->>'revision')::bigint,item->>'payload_hash',item->>'canonical_hash',item->>'operation_hash');
 end loop;
 return jsonb_build_object('id',iid,'status','pending');
exception when invalid_text_representation or check_violation or not_null_violation or unique_violation then
 raise sqlstate 'PT422' using message='Invalid or reused import manifest';
end $$;

create function public.accept_import_operation(p_manifest jsonb,p_operation text) returns jsonb
language plpgsql security definer set search_path='' as $$
#variable_conflict use_variable
declare iid uuid; op jsonb; p jsonb; item public.migration_import_items%rowtype; a public.attempts%rowtype;
 cp jsonb; answer jsonb; stored public.responses%rowtype; parent uuid; ack jsonb; uid uuid:=hsk_private.request_user_id();
begin
 perform public.begin_migration_import(p_manifest);
 iid:=(p_manifest->>'id')::uuid;
 if p_operation is null or octet_length(p_operation)>1048576 then raise sqlstate 'PT422' using message='Invalid operation size'; end if;
 op:=p_operation::jsonb;p:=op->'payload';
 select * into item from public.migration_import_items where import_id=iid and operation_id=(op->>'operation_id')::uuid for update;
 if not found or encode(sha256(convert_to(p_operation,'UTF8')),'hex') is distinct from item.operation_hash
  or op->>'profile_id' is distinct from uid::text or op->>'learner_id' is distinct from item.learner_id::text
  or op->>'device_id' is distinct from p_manifest->>'source_device_id'
  or op->>'source' is distinct from item.source or op->>'attempt_id' is distinct from item.native_id
  or op->>'payload_hash' is distinct from item.payload_hash or (op->>'revision')::bigint is distinct from item.revision
  or p->>'source' is distinct from item.source or p->>'attempt_id' is distinct from item.native_id
  or encode(sha256(convert_to((p_operation::json->'payload')::text,'UTF8')),'hex') is distinct from item.payload_hash then
  raise sqlstate 'PT422' using message='Import operation does not match immutable manifest';
 end if;
 if item.ack is not null then return item.ack; end if;
 -- Same advisory namespace/order as normal acceptance. Never overwrite existing history.
 perform pg_advisory_xact_lock(hashtextextended('hsk-operation:'||(op->>'operation_id'),0));
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array('hsk-attempt',item.learner_id,item.source,item.native_id)::text,0));
 select * into a from public.attempts where learner_id=item.learner_id and source=item.source and native_id=item.native_id for update;
 if found then
  select payload into cp from public.attempt_checkpoints where attempt_id=a.id;
  if cp is distinct from p or a.revision<>item.revision or (a.status='in_progress' and a.writer_device_id<>(op->>'device_id')::uuid) then
   raise sqlstate 'PT409' using message='Existing history differs or active writer differs',detail=jsonb_build_object('revision',a.revision,'status',a.status)::text;
  end if;
  ack:=jsonb_build_object('operation_id',op->>'operation_id','revision',item.revision,'payload_hash',item.payload_hash,'profile_id',uid,'learner_id',item.learner_id,'server_updated_at',a.server_updated_at);
 else
  ack:=public.accept_sync_operation(p_operation);
  select * into strict a from public.attempts where learner_id=item.learner_id and source=item.source and native_id=item.native_id;
 end if;
 -- Verify actual canonical rows, including correction links; a successful HTTP code is insufficient.
 for answer in select value from jsonb_array_elements(hsk_private.responses(p)) loop
  select * into stored from public.responses where attempt_id=a.id and step_id=answer->>'step' and response_index=(answer->>'index')::integer;
  if not found or stored.payload is distinct from answer->'payload' or stored.kind is distinct from answer->>'kind'
   or stored.word_id is distinct from answer->>'word' or stored.character is distinct from answer->>'character' then
   raise sqlstate 'PT409' using message='Imported response verification failed';
  end if;
  if stored.response_index>0 then
   select id into parent from public.responses where attempt_id=a.id and step_id=stored.step_id and response_index=0;
   if stored.parent_response_id is distinct from parent then raise sqlstate 'PT409' using message='Correction link mismatch'; end if;
  end if;
 end loop;
 select payload into cp from public.attempt_checkpoints where attempt_id=a.id;
 if cp is distinct from p then raise sqlstate 'PT409' using message='Checkpoint verification failed'; end if;
 update public.migration_import_items set ack=ack,attempt_id=a.id,verified_at=clock_timestamp() where import_id=iid and operation_id=item.operation_id;
 return ack;
end $$;

create function public.finish_migration_import(p_manifest jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
#variable_conflict use_variable
declare iid uuid; expected bigint; verified bigint;
begin
 perform public.begin_migration_import(p_manifest);iid:=(p_manifest->>'id')::uuid;
 select count(*),count(*) filter(where i.ack is not null and i.verified_at is not null and a.revision>=i.revision and c.revision>=i.revision)
 into expected,verified from public.migration_import_items i
 left join public.attempts a on a.id=i.attempt_id left join public.attempt_checkpoints c on c.attempt_id=a.id where i.import_id=iid;
 if expected<>jsonb_array_length(p_manifest->'items') or expected<>verified then
  return jsonb_build_object('id',iid,'status','pending','expected',expected,'verified',verified);
 end if;
 update public.migration_imports set status='completed',verified_at=coalesce(verified_at,clock_timestamp()) where id=iid;
 return jsonb_build_object('id',iid,'status','completed','expected',expected,'verified',verified,'source_hash',p_manifest->>'source_hash');
end $$;

grant create on schema public to hsk_rpc_owner;
alter function public.begin_migration_import(jsonb) owner to hsk_rpc_owner;
alter function public.accept_import_operation(jsonb,text) owner to hsk_rpc_owner;
alter function public.finish_migration_import(jsonb) owner to hsk_rpc_owner;
revoke create on schema public from hsk_rpc_owner;
set local role hsk_rpc_owner;
revoke all on function public.begin_migration_import(jsonb), public.accept_import_operation(jsonb,text),public.finish_migration_import(jsonb) from public,anon,authenticated;
grant execute on function public.begin_migration_import(jsonb), public.accept_import_operation(jsonb,text),public.finish_migration_import(jsonb) to authenticated;
reset role;
commit;
