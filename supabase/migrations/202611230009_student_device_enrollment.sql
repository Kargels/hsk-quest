begin;

-- Keep direct table writes closed to API users. The RPC owner can only
-- insert a device for the signed-in user and an assigned student link.
grant insert on public.devices to hsk_rpc_owner;
create policy student_device_enrollment on public.devices
for insert to hsk_rpc_owner
with check (
  auth_user_id = (select hsk_private.request_user_id())
  and revoked_at is null
  and last_seen_at is null
  and exists (
    select 1 from public.learner_access as access
    where access.learner_id = devices.learner_id
      and access.auth_user_id = devices.auth_user_id
      and access.role = 'student'
  )
);

grant create on schema public to hsk_rpc_owner;
set local role hsk_rpc_owner;

create function public.register_student_device(p_device_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  user_id uuid := hsk_private.request_user_id();
  learner_ids uuid[];
  device_record public.devices%rowtype;
begin
  if user_id is null then
    raise sqlstate 'PT401' using message = 'Authentication required';
  end if;
  if p_device_id is null then
    raise sqlstate 'PT422' using message = 'Installation ID required';
  end if;

  select array_agg(access.learner_id) into learner_ids
  from public.learner_access as access
  where access.auth_user_id = user_id and access.role = 'student';
  if coalesce(cardinality(learner_ids), 0) <> 1 then
    raise sqlstate 'PT403' using message = 'Exactly one assigned student required';
  end if;

  insert into public.devices (id, learner_id, auth_user_id)
  values (p_device_id, learner_ids[1], user_id)
  on conflict (id) do nothing;

  select * into device_record from public.devices where id = p_device_id;
  if not found or device_record.auth_user_id <> user_id
     or device_record.learner_id <> learner_ids[1] or device_record.revoked_at is not null then
    raise sqlstate 'PT403' using message = 'Installation unavailable';
  end if;

  return jsonb_build_object(
    'device_id', device_record.id,
    'learner_id', device_record.learner_id,
    'profile_id', user_id
  );
end;
$$;

revoke all on function public.register_student_device(uuid) from public, anon, authenticated, service_role;
grant execute on function public.register_student_device(uuid) to authenticated;
reset role;
revoke create on schema public from hsk_rpc_owner;
commit;
