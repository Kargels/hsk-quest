-- Run with psql as the project administrator after creating two Auth users.
-- Required psql values: learner_id, student_auth_id, parent_auth_id,
-- learner_display_name, learner_timezone. Use the same learner_id on retry.
\set ON_ERROR_STOP on
begin;

create temporary table approved_family on commit drop as
select
  :'learner_id'::uuid as learner_id,
  :'student_auth_id'::uuid as student_id,
  :'parent_auth_id'::uuid as parent_id,
  :'learner_display_name'::text as display_name,
  :'learner_timezone'::text as timezone;

-- Serialize this short administrative transaction with other writes to the
-- family mapping. Existing records are never reassigned.
lock table public.learners, public.learner_access in share row exclusive mode;

do $$
declare
  family record;
begin
  select * into strict family from pg_temp.approved_family;
  if family.student_id = family.parent_id or (
    select count(*) from auth.users
    where id in (family.student_id, family.parent_id)
      and email is not null and email_confirmed_at is not null
      and not is_anonymous
  ) <> 2 then
    raise exception 'Two distinct confirmed Auth users are required';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = family.timezone) then
    raise exception 'Select a valid learner timezone';
  end if;
  if exists (
    select 1 from public.learners
    where id = family.learner_id
      and (display_name <> family.display_name or timezone <> family.timezone)
  ) or exists (
    select 1 from public.learner_access
    where (learner_id = family.learner_id or auth_user_id in (family.student_id, family.parent_id))
      and not (
        learner_id = family.learner_id and (
          (auth_user_id = family.student_id and role = 'student')
          or (auth_user_id = family.parent_id and role = 'parent')
        )
      )
  ) then
    raise exception 'Existing profile or access differs. Review before applying';
  end if;

  insert into public.learners(id, display_name, timezone)
  values (family.learner_id, family.display_name, family.timezone)
  on conflict (id) do nothing;
  insert into public.learner_access(learner_id, auth_user_id, role)
  values (family.learner_id, family.student_id, 'student'),
         (family.learner_id, family.parent_id, 'parent')
  on conflict (learner_id, auth_user_id) do nothing;
end;
$$;

commit;
