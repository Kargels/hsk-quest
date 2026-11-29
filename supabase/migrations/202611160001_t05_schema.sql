-- Local T05 only. Run with the Supabase migration owner (postgres).
begin;
revoke create on schema public from public, anon, authenticated;
create schema if not exists hsk_private;
revoke all on schema hsk_private from public, anon, authenticated;
-- No login and no role membership granted to API roles.
create role hsk_rpc_owner nologin noinherit;
-- Supabase postgres is not SUPERUSER; ownership transfer requires explicit SET.
-- Administrative migration role only, never authenticator/anon/authenticated.
grant hsk_rpc_owner to postgres with inherit false, set true;
grant usage on schema public, hsk_private to hsk_rpc_owner;

create table public.learners (
 id uuid primary key default gen_random_uuid(),
 display_name text not null check(length(display_name) between 1 and 200),
 timezone text not null default 'Europe/Moscow', created_at timestamptz not null default now()
);
create table public.learner_access (
 learner_id uuid not null references public.learners(id),
 auth_user_id uuid not null references auth.users(id),
 role text not null check(role in ('student','parent')),
 primary key(learner_id,auth_user_id)
);
create index learner_access_user on public.learner_access(auth_user_id,learner_id);
create unique index learner_one_student on public.learner_access(learner_id) where role='student';
create table public.devices (
 id uuid primary key, learner_id uuid not null,
 auth_user_id uuid not null, created_at timestamptz not null default now(),
 last_seen_at timestamptz, revoked_at timestamptz,
 foreign key(learner_id,auth_user_id) references public.learner_access(learner_id,auth_user_id),
 unique(id,learner_id), unique(id,learner_id,auth_user_id)
);
create index devices_access on public.devices(learner_id,auth_user_id);
create table public.attempts (
 id uuid primary key default gen_random_uuid(), learner_id uuid not null references public.learners(id),
 native_id text not null check(length(native_id) between 1 and 200),
 source text not null check(source in ('m01','legacy_daily','legacy_pinyin','legacy_hanzi')),
 module_id text, lesson_id text, content_version text not null, scoring_version integer not null check(scoring_version=1),
 mode text, status text not null check(status in ('in_progress','completed','abandoned')),
 started_at timestamptz, ended_at timestamptz, abandoned_at timestamptz,
 writer_device_id uuid not null, revision bigint not null check(revision>=1),
 server_updated_at timestamptz not null default now(),
 foreign key(writer_device_id,learner_id) references public.devices(id,learner_id),
 unique(learner_id,source,native_id), unique(id,learner_id)
);
create index attempts_history on public.attempts(learner_id,started_at desc,id);
create index attempts_writer on public.attempts(writer_device_id,learner_id);
create table public.responses (
 id uuid primary key default gen_random_uuid(), learner_id uuid not null,
 attempt_id uuid not null, step_id text not null, kind text not null,
 word_id text, character text, skill text not null,
 response_index integer not null check(response_index>=0),
 parent_response_id uuid, occurred_at timestamptz, payload jsonb not null check(jsonb_typeof(payload)='object'),
 foreign key(attempt_id,learner_id) references public.attempts(id,learner_id),
 unique(attempt_id,step_id,response_index), unique(id,attempt_id,step_id),
 foreign key(parent_response_id,attempt_id,step_id) references public.responses(id,attempt_id,step_id),
 check((response_index=0 and parent_response_id is null) or (response_index>0 and parent_response_id is not null))
);
create index responses_learner on public.responses(learner_id,attempt_id);
create index responses_parent on public.responses(parent_response_id,attempt_id,step_id);
create table public.attempt_checkpoints (
 attempt_id uuid primary key, learner_id uuid not null, revision bigint not null check(revision>=1),
 cursor jsonb, draft jsonb, plays jsonb, heard jsonb,
 payload jsonb not null check(jsonb_typeof(payload)='object'),
 foreign key(attempt_id,learner_id) references public.attempts(id,learner_id)
);
create index checkpoints_learner on public.attempt_checkpoints(learner_id);
create table public.migration_imports (
 id uuid primary key, learner_id uuid not null references public.learners(id), source_device_id uuid not null,
 source_hash text not null check(source_hash ~ '^[a-f0-9]{64}$'), source_schema_version integer not null check(source_schema_version>0),
 status text not null check(status in ('pending','completed','failed')), counts jsonb not null default '{}',
 created_at timestamptz not null default now(),
 foreign key(source_device_id,learner_id) references public.devices(id,learner_id),
 unique(learner_id,source_device_id,source_hash)
);
create table public.sync_operations (
 operation_id uuid primary key, learner_id uuid not null, auth_user_id uuid not null, device_id uuid not null,
 attempt_id uuid not null, revision bigint not null check(revision>0),
 payload_hash text not null check(payload_hash ~ '^[a-f0-9]{64}$'),
 operation_hash text not null check(operation_hash ~ '^[a-f0-9]{64}$'),
 ack jsonb not null, accepted_at timestamptz not null default now(),
 foreign key(attempt_id,learner_id) references public.attempts(id,learner_id),
 foreign key(device_id,learner_id,auth_user_id) references public.devices(id,learner_id,auth_user_id),
 unique(attempt_id,revision)
);
create index sync_operations_owner on public.sync_operations(learner_id,accepted_at);
create index sync_operations_device on public.sync_operations(device_id,learner_id,auth_user_id);

-- Explicit policies, even for technical tables. No API INSERT/UPDATE/DELETE policy.
do $$
declare t text;
begin
 foreach t in array array['learners','learner_access','devices','attempts','responses','attempt_checkpoints','migration_imports','sync_operations'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('alter table public.%I force row level security',t);
  execute format('revoke all on public.%I from public, anon, authenticated',t);
  execute format('grant select on public.%I to authenticated, hsk_rpc_owner',t);
  execute format('grant all on public.%I to service_role',t);
  execute format('create policy rpc_owner_read on public.%I for select to hsk_rpc_owner using (true)',t);
 end loop;
end $$;
-- Self rows only avoids recursive RLS. Roles/links come only from admin provisioning.
create policy access_self on public.learner_access for select to authenticated using(auth_user_id=(select auth.uid()));
create policy learners_read on public.learners for select to authenticated using(exists(
 select 1 from public.learner_access a where a.learner_id=learners.id and a.auth_user_id=(select auth.uid())));
do $$
declare t text;
begin
 foreach t in array array['devices','attempts','responses','attempt_checkpoints','migration_imports','sync_operations'] loop
  execute format('create policy linked_read on public.%I for select to authenticated using (exists (select 1 from public.learner_access a where a.learner_id=%I.learner_id and a.auth_user_id=(select auth.uid())))',t,t);
 end loop;
 foreach t in array array['attempts','responses','attempt_checkpoints','sync_operations'] loop
  execute format('grant insert on public.%I to hsk_rpc_owner',t);
  execute format('create policy rpc_owner_insert on public.%I for insert to hsk_rpc_owner with check(true)',t);
 end loop;
 foreach t in array array['attempts','attempt_checkpoints','devices'] loop
  execute format('grant update on public.%I to hsk_rpc_owner',t);
  execute format('create policy rpc_owner_update on public.%I for update to hsk_rpc_owner using(true) with check(true)',t);
 end loop;
end $$;
-- hsk_rpc_owner cannot UPDATE/DELETE accepted answers or receipts or provision users.
commit;
