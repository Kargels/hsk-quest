begin;
-- Bounded batches for whole-period analytics. No elevated role, writes or current-content grading.
create function public.parent_analytics_page(p_learner uuid,p_days integer default 7,p_offset integer default 0,p_limit integer default 25)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare view jsonb; result jsonb;
begin
 -- Shared authorization, period validation and timezone definitions with T08.
 view:=public.parent_dashboard(p_learner,p_days,0,1);
 if p_offset is null or p_offset<0 or p_limit is null or p_limit not between 1 and 50 then raise sqlstate 'PT422' using message='Invalid analytics page'; end if;
 with page as (
  select a.* from public.attempts a where a.learner_id=p_learner and
   (p_days=0 or (a.started_at>=(view->>'period_from')::timestamptz and a.started_at<(view->>'period_until')::timestamptz))
  order by a.started_at desc nulls last,a.id desc limit p_limit offset p_offset
 )
 select jsonb_build_object('learner_id',p_learner,'period_days',p_days,'period_from',view->'period_from','period_until',view->'period_until','total',view->'total','revision',view->'revision','queried_at',transaction_timestamp(),
  'rows',coalesce(jsonb_agg(jsonb_build_object('attempt',to_jsonb(a),'payload',cp.payload,'responses',coalesce((select jsonb_agg(to_jsonb(r) order by r.step_id,r.response_index) from public.responses r where r.attempt_id=a.id),'[]'::jsonb)) order by a.started_at desc nulls last,a.id desc),'[]'::jsonb)) into result
 from page a left join public.attempt_checkpoints cp on cp.attempt_id=a.id;
 return result;
end $$;
revoke all on function public.parent_analytics_page(uuid,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.parent_analytics_page(uuid,integer,integer,integer) to authenticated;
commit;
