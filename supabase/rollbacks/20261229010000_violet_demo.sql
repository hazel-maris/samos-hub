-- Rollback for 20261229010000_violet_demo.sql: restores the previous
-- rate limit and demo reset, then drops the demo transcript table.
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
    -- Visitors could set up two-factor sign-in, which would lock everyone
    -- else out of the demo.
    delete from auth.mfa_factors where user_id = demo_id;
    perform private.demo_seed(demo_id);
    accounts := accounts + 1;
  end loop;
  return accounts;
end;
$$;

drop table if exists public.violet_demo_messages;
