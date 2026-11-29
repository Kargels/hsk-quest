-- Read-only, SECURITY INVOKER: all underlying tables remain subject to user RLS.
begin;
create function public.parent_dashboard(p_learner uuid,p_days integer default 7,p_offset integer default 0,p_limit integer default 10)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare zone text; lower_bound timestamptz; upper_bound timestamptz; result jsonb;
begin
 if auth.uid() is null then raise sqlstate 'PT401' using message='Authentication required'; end if;
 if not exists(select 1 from public.learner_access where learner_id=p_learner and auth_user_id=auth.uid() and role='parent') then
  raise sqlstate 'PT403' using message='Linked parent access required';
 end if;
 if p_days is null or p_days not in (0,7,30) or p_offset is null or p_offset<0 or p_limit is null or p_limit not between 1 and 50 then
  raise sqlstate 'PT422' using message='Invalid period or page';
 end if;
 select timezone into zone from public.learners where id=p_learner;
 if zone is null or not exists(select 1 from pg_catalog.pg_timezone_names where name=zone) then raise sqlstate 'PT422' using message='Invalid learner timezone'; end if;
 if p_days<>0 then
  lower_bound:=((transaction_timestamp() at time zone zone)::date-(p_days-1))::timestamp at time zone zone;
  upper_bound:=((transaction_timestamp() at time zone zone)::date+1)::timestamp at time zone zone;
 end if;
 with all_rows as materialized (
  select a.*,cp.payload,
   count(*) filter(where a.started_at is not null) over(partition by a.source,a.module_id,
     coalesce(a.lesson_id,cp.payload#>>'{raw,record,wordId}',cp.payload#>>'{reference,word,id}','__training__'),a.content_version,a.mode
     order by a.started_at asc nulls last,a.id rows unbounded preceding) as ordinal,
   count(*) over(partition by a.source,a.module_id,coalesce(a.lesson_id,cp.payload#>>'{raw,record,wordId}',cp.payload#>>'{reference,word,id}','__training__'),a.content_version,a.mode,a.started_at) as time_peers
  from public.attempts a left join public.attempt_checkpoints cp on cp.attempt_id=a.id where a.learner_id=p_learner
 ), selected as materialized (
  select * from all_rows where p_days=0 or (started_at>=lower_bound and started_at<upper_bound)
 ), numbered as (
  select id,source,module_id,lesson_id,content_version,scoring_version,mode,status,started_at,ended_at,abandoned_at,revision,server_updated_at,
    case when started_at is not null and time_peers=1 then ordinal end as occurrence,
    case source when 'm01' then payload#>>'{reference,lesson,title}' when 'legacy_pinyin' then payload#>>'{reference,word,hanzi}' end as saved_title,
    coalesce(mode,payload#>>'{raw,record,first,mode}',payload#>>'{raw,draft,mode}',payload#>>'{raw,mode}') as saved_mode
  from selected
 ), page as (
  select * from numbered order by started_at desc nulls last,id desc limit p_limit offset p_offset
 )
 select jsonb_build_object(
  'learner',(select jsonb_build_object('id',id,'display_name',display_name,'timezone',timezone) from public.learners where id=p_learner),
  'period_days',p_days,'period_from',lower_bound,'period_until',upper_bound,'queried_at',transaction_timestamp(),
  'total',(select count(*) from selected),
  'completed',(select count(*) from selected where status='completed'),
  'in_progress',(select count(*) from selected where status='in_progress'),
  'abandoned',(select count(*) from selected where status='abandoned'),
  'unique_m01',(select count(distinct (module_id,lesson_id)) from selected where source='m01' and status='completed' and lesson_id is not null),
  'unique_daily',(select count(distinct coalesce(lesson_id,payload#>>'{raw,day}',native_id)) from selected where source='legacy_daily' and status='completed'),
  'legacy_completed',(select count(*) from selected where source<>'m01' and status='completed'),
  'unknown_start',(select count(*) from all_rows where started_at is null),
  'latest',(select to_jsonb(n) from numbered n order by server_updated_at desc,id desc limit 1),
  'last_result_received_at',(select max(server_updated_at) from all_rows),
  'last_sync_at',(select max(t) from (
    select accepted_at t from public.sync_operations where learner_id=p_learner
    union all select verified_at from public.migration_import_items where learner_id=p_learner and verified_at is not null
  ) acknowledgements),
  'revision',(select coalesce(md5(string_agg(id::text||':'||revision::text,',' order by id)),'empty') from all_rows),
  'rows',coalesce((select jsonb_agg(to_jsonb(page) order by started_at desc nulls last,id desc) from page),'[]'::jsonb)
 ) into result;
 return result;
end $$;

create function public.parent_attempt_detail(p_learner uuid,p_attempt uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
 if auth.uid() is null then raise sqlstate 'PT401' using message='Authentication required'; end if;
 if not exists(select 1 from public.learner_access where learner_id=p_learner and auth_user_id=auth.uid() and role='parent') then raise sqlstate 'PT403' using message='Linked parent access required'; end if;
 select jsonb_build_object('attempt',to_jsonb(a),'checkpoint',to_jsonb(cp),
  'responses',coalesce((select jsonb_agg(to_jsonb(r) order by step_id,response_index) from public.responses r where r.attempt_id=a.id),'[]'::jsonb),
  'queried_at',transaction_timestamp()) into result
 from public.attempts a left join public.attempt_checkpoints cp on cp.attempt_id=a.id where a.id=p_attempt and a.learner_id=p_learner;
 if result is null then raise sqlstate 'PT403' using message='Attempt unavailable for this learner'; end if;
 return result;
end $$;
revoke all on function public.parent_dashboard(uuid,integer,integer,integer),public.parent_attempt_detail(uuid,uuid) from public,anon,authenticated;
grant execute on function public.parent_dashboard(uuid,integer,integer,integer),public.parent_attempt_detail(uuid,uuid) to authenticated;
commit;
