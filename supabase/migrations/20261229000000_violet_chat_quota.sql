-- Rate limit for the violet-chat Edge Function, kept per user in the
-- database so it holds across function instances.
--   * at least 2 seconds between messages
--   * at most 300 messages a day (Eastern time)
-- The table has row-level security and no policies: only
-- public.violet_take_quota() (security definer) reads or writes it.
--
-- Rollback: supabase/rollbacks/20261229000000_violet_chat_quota.sql

create table public.violet_chat_usage (
  user_id uuid primary key references auth.users (id) on delete cascade,
  day     date not null,
  count   integer not null default 0 check (count >= 0),
  last_at timestamptz not null
);

comment on table public.violet_chat_usage is
  'Per-user message counts for the violet-chat rate limit. No message content.';

alter table public.violet_chat_usage enable row level security;

-- Returns 'ok' (and counts the message), 'too_fast', 'daily_limit' or
-- 'unauthenticated'. Runs as the caller's session, so auth.uid() is the
-- signed-in user.
create or replace function public.violet_take_quota()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  today date := (now() at time zone 'America/New_York')::date;
  usage public.violet_chat_usage%rowtype;
begin
  if uid is null then
    return 'unauthenticated';
  end if;

  insert into public.violet_chat_usage (user_id, day, count, last_at)
  values (uid, today, 0, '-infinity')
  on conflict (user_id) do nothing;

  select * into usage from public.violet_chat_usage where user_id = uid for update;

  if usage.last_at > now() - interval '2 seconds' then
    return 'too_fast';
  end if;
  if usage.day = today and usage.count >= 300 then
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
