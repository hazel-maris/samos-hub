-- Rollback for 20261228000000_demo_account.sql. Real accounts are not
-- affected either way. To remove the demo user itself as well, delete it in
-- Authentication > Users (its rows go with it).
select cron.unschedule('demo-reset-nightly')
  where exists (select 1 from cron.job where jobname = 'demo-reset-nightly');

drop trigger if exists protect_demo_login on auth.users;
drop trigger if exists demo_guard on public.upcoming_items;
drop trigger if exists demo_guard on public.grocery_items;
drop trigger if exists demo_guard on public.grocery_defaults;
drop trigger if exists demo_guard on public.triage_items;
drop trigger if exists demo_guard on public.triage_goals;
drop trigger if exists demo_guard on public.triage_tasks;
drop trigger if exists demo_guard on public.recipes;
drop trigger if exists demo_guard on public.currently_reading;
drop trigger if exists demo_guard on public.morning_overrides;
drop trigger if exists demo_guard on public.samos_memories;

drop policy if exists "Demo: no watch pairing" on public.samos_watch_tokens;
drop policy if exists "Demo: no watch pairing (update)" on public.samos_watch_tokens;

drop function if exists private.demo_reset();
drop function if exists private.demo_seed(uuid);
drop function if exists private.protect_demo_login();
drop function if exists private.demo_guard();
drop function if exists private.is_demo();
