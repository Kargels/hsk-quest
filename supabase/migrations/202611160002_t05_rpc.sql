begin;
-- Supabase postgres has USAGE on auth but cannot grant it to a custom role.
-- This private, no-argument bridge exposes only auth.uid(), no data or caller input.
create function hsk_private.request_user_id() returns uuid
language sql stable security definer set search_path='' as $$ select auth.uid() $$;
revoke all on function hsk_private.request_user_id() from public,anon,authenticated,service_role;
grant execute on function hsk_private.request_user_id() to hsk_rpc_owner;
-- Private pure normalizer. No dynamic SQL, grading, or mutable search_path.
create function hsk_private.responses(p jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare r jsonb; a jsonb; s jsonb; result jsonb:='[]'; rows jsonb; fixes jsonb;
 source text:=p->>'source'; raw jsonb:=p->'raw'; step text; kind text; skill text;
 n integer; j integer; word text; ch text;
begin
 if jsonb_typeof(raw) is distinct from 'object' then raise sqlstate 'PT422' using message='raw must be an object'; end if;
 rows:=case source when 'm01' then raw->'answers' when 'legacy_daily' then raw->'answers'
  when 'legacy_hanzi' then raw->'records' when 'legacy_pinyin' then
   case when raw->'record'='null'::jsonb then '[]'::jsonb else jsonb_build_array(raw->'record') end end;
 if jsonb_typeof(rows) is distinct from 'array' then raise sqlstate 'PT422' using message='Invalid answer collection'; end if;
 if source='legacy_daily' and (jsonb_typeof(raw->'items') is distinct from 'array'
  or jsonb_array_length(rows)>jsonb_array_length(raw->'items')) then
  raise sqlstate 'PT422' using message='Invalid daily items';
 end if;
 n:=0;
 for r in select value from jsonb_array_elements(rows) loop
  if jsonb_typeof(r) is distinct from 'object' then raise sqlstate 'PT422' using message='Invalid record'; end if;
  word:=null; ch:=null;
  if source='m01' then
   step:=r->>'step';
   select value into s from jsonb_array_elements(p#>'{reference,lesson,steps}') where value->>'id'=step;
   if s is null then raise sqlstate 'PT422' using message='Unknown M01 step'; end if;
   kind:=s->>'kind'; word:=s->>'word'; ch:=s->>'character';
   fixes:=r->'corrections'; a:=r->'first';
  elsif source='legacy_daily' then
   step:=raw->'items'->>n; kind:=coalesce(r->>'mode',case when step like 'listen:%' then 'listening' else 'visual' end);
   word:=r->>'wordId'; a:=r; fixes:='[]';
   if r ? 'questionKey' and r->>'questionKey' is distinct from step then raise sqlstate 'PT422' using message='Daily step mismatch'; end if;
  elsif source='legacy_pinyin' then
   step:=r->>'wordId'; word:=step; kind:='pinyin'; a:=r->'first'; fixes:=r->'corrections';
  else
   step:=r->>'id'; kind:='hanzi'; a:=r->'first'; fixes:=r->'practice'; word:=a->>'wordId'; ch:=a->>'character';
  end if;
  if step is null or length(step) not between 1 and 200 or kind is null or jsonb_typeof(a) is distinct from 'object'
   or jsonb_typeof(fixes) is distinct from 'array' then raise sqlstate 'PT422' using message='Invalid answer shape'; end if;
  skill:=case when source='m01' then coalesce(s->>'skill',kind) when kind='visual' then 'recognition' when kind='hanzi' then 'writing' when kind='pinyin' then 'pinyin' when kind in ('listening','listen') then 'listening' else kind end;
  step:=jsonb_build_array(source,p->>'content_version',p->>'lesson_id',step)::text;
  if source='legacy_hanzi' and (a->>'id' is distinct from r->>'id' or a->>'trainingId' is distinct from p->>'attempt_id') then
   raise sqlstate 'PT422' using message='Writing answer identity mismatch';
  end if;
  j:=0;
  for a in select value from jsonb_array_elements(jsonb_build_array(a)||fixes) loop
   if jsonb_typeof(a) is distinct from 'object' then raise sqlstate 'PT422' using message='Invalid correction'; end if;
   if source='legacy_hanzi' and (a->>'trainingId' is distinct from p->>'attempt_id'
    or a->>'wordId' is distinct from word or a->>'character' is distinct from ch
    or (j>0 and a->>'sourceId' is distinct from r#>>'{first,id}')) then
    raise sqlstate 'PT422' using message='Writing correction identity mismatch';
   end if;
   if source='m01' and j>0 and a->>'sourceId' is distinct from r#>>'{first,id}' then
    raise sqlstate 'PT422' using message='M01 correction identity mismatch';
   end if;
   result:=result||jsonb_build_array(jsonb_build_object('step',step,'index',j,'kind',kind,'skill',skill,'word',word,'character',ch,'payload',a));
   j:=j+1;
  end loop;
  if source='legacy_hanzi' then
   if jsonb_typeof(r->'modelViews') is distinct from 'array' then raise sqlstate 'PT422' using message='Invalid model views'; end if;
   j:=0;
   for a in select value from jsonb_array_elements(r->'modelViews') loop
    result:=result||jsonb_build_array(jsonb_build_object('step',step||'/modelViews','index',j,'kind','model_view','skill','writing','word',word,'character',ch,'payload',jsonb_build_object('event',a)));
    j:=j+1;
   end loop;
  end if;
  n:=n+1;
 end loop;
 if exists(select 1 from jsonb_array_elements(result) e group by e->>'step',e->>'index' having count(*)>1) then
  raise sqlstate 'PT422' using message='Duplicate answer key';
 end if;
 return result;
end $$;

create function public.accept_sync_operation(p_operation text) returns jsonb
language plpgsql security definer set search_path='' as $$
#variable_conflict use_variable
declare
 op jsonb; p jsonb; raw jsonb; uid uuid:=hsk_private.request_user_id(); lid uuid; did uuid; oid uuid;
 rev bigint; base bigint; source text; native text; content text; status text;
 payload_hash text; operation_hash text; receipt public.sync_operations%rowtype;
 attempt public.attempts%rowtype; old_payload jsonb; normalized jsonb; prior jsonb; e jsonb;
 parent_id uuid; ack jsonb; stamp timestamptz:=clock_timestamp(); k text; old_value jsonb;
begin
 if uid is null then raise sqlstate 'PT401' using message='Authentication required'; end if;
 if p_operation is null or octet_length(p_operation)>1048576 then raise sqlstate 'PT422' using message='Operation exceeds 1 MiB'; end if;
 begin
  op:=p_operation::jsonb; p:=op->'payload'; raw:=p->'raw';
  lid:=(op->>'learner_id')::uuid; did:=(op->>'device_id')::uuid; oid:=(op->>'operation_id')::uuid;
  base:=(op->>'base_revision')::bigint; rev:=(op->>'revision')::bigint;
 exception when others then raise sqlstate 'PT422' using message='Invalid operation encoding'; end;
 if jsonb_typeof(op) is distinct from 'object' or jsonb_typeof(p) is distinct from 'object'
  or lid is null or did is null or oid is null or base is null or rev is null
  or base<0 or rev<>base+1 or rev>9007199254740991
  or (op->>'revision') !~ '^[0-9]+$' or (op->>'base_revision') !~ '^[0-9]+$'
  or jsonb_typeof(op->'revision') is distinct from 'number' or jsonb_typeof(op->'base_revision') is distinct from 'number'
  or op->'schema_version' is distinct from '1'::jsonb or p->'scoring_version' is distinct from '1'::jsonb
 then raise sqlstate 'PT422' using message='Unsupported operation schema or revision'; end if;
 if op->>'profile_id' is distinct from uid::text then raise sqlstate 'PT403' using message='Wrong profile'; end if;
 -- Authorize against administrator-maintained relations, never JWT user metadata.
 perform 1 from public.learner_access where learner_id=lid and auth_user_id=uid and role='student';
 if not found then raise sqlstate 'PT403' using message='Student access required'; end if;
 perform 1 from public.devices where id=did and learner_id=lid and auth_user_id=uid and revoked_at is null for share;
 if not found then raise sqlstate 'PT403' using message='Device not registered or revoked'; end if;
 payload_hash:=encode(sha256(convert_to((p_operation::json->'payload')::text,'UTF8')),'hex');
 operation_hash:=encode(sha256(convert_to(p_operation,'UTF8')),'hex');
 if op->>'payload_hash' is distinct from payload_hash then raise sqlstate 'PT422' using message='Payload hash mismatch'; end if;
 -- Consistent lock order: receipt ID, then natural attempt key. Hash collision only serializes unrelated work.
 perform pg_advisory_xact_lock(hashtextextended('hsk-operation:'||oid::text,0));
 select * into receipt from public.sync_operations where operation_id=oid;
 if found then
  if receipt.auth_user_id<>uid or receipt.learner_id<>lid or receipt.device_id<>did or receipt.operation_hash<>operation_hash then
   raise sqlstate 'PT422' using message='Operation ID reused with different content';
  end if;
  return receipt.ack;
 end if;
 source:=op->>'source'; native:=op->>'attempt_id'; content:=op->>'content_version'; status:=p->>'status';
 if source is null or source not in ('m01','legacy_daily','legacy_pinyin','legacy_hanzi') or native is null or length(native) not between 1 and 200
  or p->>'source' is distinct from source or p->>'attempt_id' is distinct from native or p->>'content_version' is distinct from content
  or content is distinct from (case when source='m01' then 'm01-v1' else 'legacy-v0.5.1' end)
  or status is null or status not in ('in_progress','completed','abandoned')
  or jsonb_typeof(p->'reference') is distinct from 'object' or jsonb_typeof(raw) is distinct from 'object'
 then raise sqlstate 'PT422' using message='Invalid attempt envelope'; end if;
 if source='legacy_pinyin' then
  if coalesce(raw#>>'{record,id}',raw#>>'{draft,id}') is distinct from native
   or (raw#>>'{draft,id}' is not null and raw#>>'{draft,id}'<>native)
  then raise sqlstate 'PT422' using message='Pinyin identity mismatch'; end if;
 else
  if raw->>'id' is distinct from native then raise sqlstate 'PT422' using message='Attempt identity mismatch'; end if;
 end if;
 if source='m01' and (p->>'lesson_id' is null or p->>'lesson_id' not in ('L01','L02','L03','L04','L05')
  or raw->>'lesson' is distinct from p->>'lesson_id' or jsonb_typeof(p#>'{reference,lesson,steps}') is distinct from 'array') then
  raise sqlstate 'PT422' using message='Invalid M01 lesson';
 end if;
 if (source='m01' and status='completed' and raw->>'endedAt' is null)
  or (source='legacy_hanzi' and status='completed' and raw->>'completedAt' is null)
  or (source='m01' and raw->>'endedAt' is not null and status<>'completed') then
  raise sqlstate 'PT422' using message='Inconsistent terminal status';
 end if;
 normalized:=hsk_private.responses(p);
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array('hsk-attempt',lid,source,native)::text,0));
 select * into attempt from public.attempts where learner_id=lid and attempts.source=source and native_id=native for update;
 if found then
  if attempt.writer_device_id<>did or attempt.revision<>base or attempt.status<>'in_progress' then
   raise sqlstate 'PT409' using message='Revision, writer or terminal conflict', detail=jsonb_build_object('revision',attempt.revision,'status',attempt.status)::text;
  end if;
  select payload into old_payload from public.attempt_checkpoints where attempt_id=attempt.id;
  if old_payload->'reference' is distinct from p->'reference' or old_payload->'lesson_id' is distinct from p->'lesson_id'
   or old_payload->'content_version' is distinct from p->'content_version' then
   raise sqlstate 'PT422' using message='Content identity changed';
  end if;
  foreach k in array array['id','lesson','startedAt','items','order','mode'] loop
   if old_payload->'raw' ? k and old_payload->'raw'->k is distinct from raw->k then
    raise sqlstate 'PT422' using message='Attempt identity changed';
   end if;
  end loop;
  if source='legacy_pinyin' and coalesce(old_payload#>>'{raw,record,wordId}',old_payload#>>'{raw,draft,wordId}')
    is distinct from coalesce(raw#>>'{record,wordId}',raw#>>'{draft,wordId}') then
   raise sqlstate 'PT422' using message='Pinyin word changed';
  end if;
  if source='legacy_pinyin' and old_payload#>'{raw,record}' is not null and old_payload#>'{raw,record}'<>'null'::jsonb
   and ((old_payload#>'{raw,record}') - 'first' - 'corrections') is distinct from ((raw->'record') - 'first' - 'corrections') then
   raise sqlstate 'PT422' using message='Pinyin record identity changed';
  end if;
  -- Already generated daily option sets never change, even before an answer exists.
  for k,old_value in select key,value from jsonb_each(coalesce(old_payload#>'{raw,optionSets}','{}')) loop
   if old_value is distinct from raw->'optionSets'->k then raise sqlstate 'PT422' using message='Options changed'; end if;
  end loop;
  prior:=hsk_private.responses(old_payload);
  for e in select value from jsonb_array_elements(prior) loop
   if not normalized @> jsonb_build_array(e) then raise sqlstate 'PT422' using message='Accepted answer removed or changed'; end if;
  end loop;
  -- Exact equality, not just JSON containment (extra keys also count as a mutation).
  for e in select value from jsonb_array_elements(normalized) loop
   select value into old_value from jsonb_array_elements(prior) where value->'step'=e->'step' and value->'index'=e->'index';
   if found and old_value is distinct from e then raise sqlstate 'PT422' using message='Accepted answer changed'; end if;
  end loop;
 else
  if base<>0 then raise sqlstate 'PT409' using message='Initial revision must start at zero'; end if;
  insert into public.attempts(learner_id,native_id,source,module_id,lesson_id,content_version,scoring_version,mode,status,writer_device_id,revision)
   values(lid,native,source,case when source='m01' then 'M01' end,p->>'lesson_id',content,1,coalesce(raw->>'mode',p#>>'{reference,lesson,type}'),status,did,rev)
   returning * into attempt;
 end if;
 -- Accepted rows have INSERT privilege only. No upsert can overwrite a first response.
 for e in select value from jsonb_array_elements(normalized) order by (value->>'index')::integer loop
  if not exists(select 1 from public.responses where attempt_id=attempt.id and step_id=e->>'step' and response_index=(e->>'index')::integer) then
   parent_id:=null;
   if (e->>'index')::integer>0 then
    select id into strict parent_id from public.responses where attempt_id=attempt.id and step_id=e->>'step' and response_index=0;
   end if;
   insert into public.responses(learner_id,attempt_id,step_id,kind,word_id,character,skill,response_index,parent_response_id,occurred_at,payload)
    values(lid,attempt.id,e->>'step',e->>'kind',e->>'word',e->>'character',e->>'skill',(e->>'index')::integer,parent_id,
      coalesce(e#>>'{payload,at}',e#>>'{payload,endedAt}')::timestamptz,e->'payload');
  end if;
 end loop;
 stamp:=clock_timestamp();
 update public.attempts set status=p->>'status',revision=rev,server_updated_at=stamp,
  started_at=(raw->>'startedAt')::timestamptz,ended_at=coalesce(raw->>'endedAt',raw->>'completedAt')::timestamptz,
  abandoned_at=(raw->>'abandonedAt')::timestamptz where id=attempt.id;
 insert into public.attempt_checkpoints(attempt_id,learner_id,revision,cursor,draft,plays,heard,payload)
  values(attempt.id,lid,rev,raw->'cursor',raw->'draft',raw->'plays',raw->'heard',p)
  on conflict(attempt_id) do update set revision=excluded.revision,cursor=excluded.cursor,draft=excluded.draft,plays=excluded.plays,heard=excluded.heard,payload=excluded.payload;
 ack:=jsonb_build_object('operation_id',oid,'revision',rev,'payload_hash',payload_hash,'profile_id',uid,'learner_id',lid,'server_updated_at',stamp);
 insert into public.sync_operations(operation_id,learner_id,auth_user_id,device_id,attempt_id,revision,payload_hash,operation_hash,ack,accepted_at)
  values(oid,lid,uid,did,attempt.id,rev,payload_hash,operation_hash,ack,stamp);
 -- Avoid lock upgrades on the device: acceptance doesn't need to mutate last_seen_at.
 return ack;
exception
 when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
  raise sqlstate 'PT422' using message='Invalid scalar value';
end $$;

grant create on schema public,hsk_private to hsk_rpc_owner;
alter function hsk_private.responses(jsonb) owner to hsk_rpc_owner;
alter function public.accept_sync_operation(text) owner to hsk_rpc_owner;
revoke create on schema public,hsk_private from hsk_rpc_owner;
-- Ownership has changed: grants/revokes must run as the actual function owner.
set local role hsk_rpc_owner;
revoke all on function hsk_private.responses(jsonb) from public,anon,authenticated;
revoke all on function public.accept_sync_operation(text) from public,anon,authenticated;
grant execute on function public.accept_sync_operation(text) to authenticated;
reset role;
commit;
