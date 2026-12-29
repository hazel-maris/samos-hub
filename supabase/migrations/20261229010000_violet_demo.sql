-- Violet Demo: the demo account chats with a separate agent ("Violet
-- Demo", aws/violet-demo/), never with the real Violet.
--   * public.violet_demo_messages keeps demo transcripts, apart from
--     everything else, so the owner can read what visitors asked. Only the
--     violet-chat Edge Function writes it (service role); nobody can read it
--     through the API. The nightly demo reset clears it.
--   * The rate limit is lower for demo accounts, which every visitor
--     shares: 150 messages a day and 1 second apart, in total.
--
-- Rollback: supabase/rollbacks/20261229010000_violet_demo.sql

create table public.violet_demo_messages (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  session_id uuid not null,
  role       text not null check (role in ('user', 'assistant')),
  content    text not null check (char_length(content) <= 20000),
  created_at timestamptz not null default now()
);

comment on table public.violet_demo_messages is
  'Transcripts of public-demo chats with Violet Demo. Cleared nightly by private.demo_reset().';

create index violet_demo_messages_session_idx on public.violet_demo_messages (session_id, id);

alter table public.violet_demo_messages enable row level security;
revoke all on public.violet_demo_messages from anon, authenticated;

create or replace function public.violet_take_quota()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  today date := (now() at time zone 'America/New_York')::date;
  demo boolean := private.is_demo();
  daily_limit integer := case when demo then 150 else 300 end;
  spacing interval := case when demo then interval '1 second' else interval '2 seconds' end;
  usage public.violet_chat_usage%rowtype;
begin
  if uid is null then
    return 'unauthenticated';
  end if;

  insert into public.violet_chat_usage (user_id, day, count, last_at)
  values (uid, today, 0, '-infinity')
  on conflict (user_id) do nothing;

  select * into usage from public.violet_chat_usage where user_id = uid for update;

  if usage.last_at > now() - spacing then
    return 'too_fast';
  end if;
  if usage.day = today and usage.count >= daily_limit then
    return 'daily_limit';
  end if;

  update public.violet_chat_usage
  set day     = today,
      count   = case when usage.day = today then usage.count + 1 else 1 end,
      last_at = now()
  where user_id = uid;

  return 'ok';
end;
$$;

revoke all on function public.violet_take_quota() from public, anon;
grant execute on function public.violet_take_quota() to authenticated;

-- The nightly demo reset now also clears demo chats and the demo's count.
create or replace function private.demo_reset()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  demo_id uuid;
  accounts integer := 0;
begin
  for demo_id in
    select id from auth.users
    where coalesce((raw_app_meta_data ->> 'demo')::boolean, false)
  loop
    delete from public.upcoming_items             where user_id = demo_id;
    delete from public.morning_overrides          where user_id = demo_id;
    delete from public.morning_schedule           where user_id = demo_id;
    delete from public.grocery_items              where user_id = demo_id;
    delete from public.grocery_defaults           where user_id = demo_id;
    delete from public.triage_items               where user_id = demo_id;
    delete from public.triage_goals               where user_id = demo_id;  -- tasks go with them
    delete from public.triage_tasks               where user_id = demo_id;
    delete from public.recipes                    where user_id = demo_id;
    delete from public.currently_reading          where user_id = demo_id;
    delete from public.samos_memories             where user_id = demo_id;
    delete from public.samos_personality_settings where user_id = demo_id;
    delete from public.samos_command_context      where user_id = demo_id;
    delete from public.samos_pending_delete       where user_id = demo_id;
    delete from public.samos_watch_tokens         where user_id = demo_id;
    delete from public.violet_demo_messages       where user_id = demo_id;
    delete from public.violet_chat_usage          where user_id = demo_id;
    -- Visitors could set up two-factor sign-in, which would lock everyone
    -- else out of the demo.
    delete from auth.mfa_factors where user_id = demo_id;
    perform private.demo_seed(demo_id);
    accounts := accounts + 1;
  end loop;
  return accounts;
end;
$$;
