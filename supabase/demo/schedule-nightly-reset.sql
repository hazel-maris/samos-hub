-- Schedules the nightly demo reset (run once, after the migration).
create extension if not exists pg_cron;

select cron.schedule(
  'demo-reset-nightly',
  '0 8 * * *',  -- 08:00 UTC = 3 AM Eastern (4 AM during daylight time)
  'select private.demo_reset()');
