-- Demo account: a public "Try the demo" login filled with made-up data.
--
-- A user is a demo user when their app_metadata has "demo": true. Only the
-- server can set app_metadata, so visitors can't turn it on or off.
-- Every rule below starts with "not a demo user -> allowed", so real
-- accounts behave exactly as before.
--
-- What this adds:
--   1. Limits for demo users: how many rows they can add and how long
--      each row can be.
--   2. No Watch pairing for demo users, so the demo can never reach
--      samos-command (and its OpenAI key).
--   3. Visitors can't change the demo account's email or password.
--   4. private.demo_reset(), which clears the demo account and puts the
--      starter data back. pg_cron runs it every night
--      (supabase/demo/schedule-nightly-reset.sql).
--
-- Rollback: supabase/rollbacks/20261228000000_demo_account.sql

create schema if not exists private;
revoke all on schema private from public;
-- Row-level security policies run as the signed-in user, so they need to
-- reach private.is_demo(). Nothing else in this schema is granted.
grant usage on schema private to authenticated;


-- ------------------------------------------------------------
-- Who is a demo user?
-- ------------------------------------------------------------

create or replace function private.is_demo()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((auth.jwt() -> 'app_metadata' ->> 'demo')::boolean, false)
$$;

revoke all on function private.is_demo() from public;
grant execute on function private.is_demo() to authenticated;


-- ------------------------------------------------------------
-- 1. Limits on what demo users can add
--    trigger arguments: maximum rows per user, maximum row size (characters)
-- ------------------------------------------------------------

create or replace function private.demo_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  max_rows  integer := tg_argv[0]::integer;
  max_chars integer := tg_argv[1]::integer;
  row_count integer;
begin
  if not private.is_demo() then
    return new;
  end if;

  if length(row_to_json(new)::text) > max_chars then
    raise exception 'That is too long for the demo. Please try something shorter.'
      using errcode = 'check_violation';
  end if;

  if tg_op = 'INSERT' then
    execute format('select count(*) from %I.%I where user_id = $1',
                   tg_table_schema, tg_table_name)
      into row_count
      using new.user_id;

    if row_count >= max_rows then
      raise exception 'The demo is full. Delete something to make room, or come back tomorrow after it resets.'
        using errcode = 'check_violation';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.demo_guard() from public;

create trigger demo_guard before insert or update on public.upcoming_items
  for each row execute function private.demo_guard('150', '3000');
create trigger demo_guard before insert or update on public.grocery_items
  for each row execute function private.demo_guard('150', '2000');
create trigger demo_guard before insert or update on public.grocery_defaults
  for each row execute function private.demo_guard('150', '2000');
create trigger demo_guard before insert or update on public.triage_items
  for each row execute function private.demo_guard('150', '3000');
create trigger demo_guard before insert or update on public.triage_goals
  for each row execute function private.demo_guard('40', '2000');
create trigger demo_guard before insert or update on public.triage_tasks
  for each row execute function private.demo_guard('200', '2000');
create trigger demo_guard before insert or update on public.recipes
  for each row execute function private.demo_guard('40', '40000');
create trigger demo_guard before insert or update on public.currently_reading
  for each row execute function private.demo_guard('20', '2000');
create trigger demo_guard before insert or update on public.morning_overrides
  for each row execute function private.demo_guard('60', '1000');
create trigger demo_guard before insert or update on public.samos_memories
  for each row execute function private.demo_guard('50', '1500');


-- ------------------------------------------------------------
-- 2. No Watch pairing for demo users. Restrictive policies are combined
--    with the existing ones using AND, so they can only take permissions
--    away.
-- ------------------------------------------------------------

create policy "Demo: no watch pairing"
  on public.samos_watch_tokens as restrictive for insert to authenticated
  with check (not private.is_demo());

create policy "Demo: no watch pairing (update)"
  on public.samos_watch_tokens as restrictive for update to authenticated
  using (not private.is_demo())
  with check (not private.is_demo());


-- ------------------------------------------------------------
-- 3. Keep the demo login working: visitors can't change its email,
--    password, phone or metadata. Maintenance (an admin setting
--    demo.maintenance = 'on' in the same transaction) can.
-- ------------------------------------------------------------

create or replace function private.protect_demo_login()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce((old.raw_app_meta_data ->> 'demo')::boolean, false)
     and coalesce(current_setting('demo.maintenance', true), '') <> 'on' then
    new.email                      := old.email;
    new.encrypted_password         := old.encrypted_password;
    new.email_change               := old.email_change;
    new.email_change_token_new     := old.email_change_token_new;
    new.email_change_token_current := old.email_change_token_current;
    new.phone                      := old.phone;
    new.phone_change               := old.phone_change;
    new.raw_app_meta_data          := old.raw_app_meta_data;
    new.raw_user_meta_data         := old.raw_user_meta_data;
    new.banned_until               := old.banned_until;
  end if;
  return new;
end;
$$;

revoke all on function private.protect_demo_login() from public;

create trigger protect_demo_login before update on auth.users
  for each row execute function private.protect_demo_login();


-- ------------------------------------------------------------
-- 4. The starter data, and the nightly reset
-- ------------------------------------------------------------

create or replace function private.demo_seed(demo_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  goal_id uuid;
begin
  -- Upcoming: dates are relative to today, so the demo always has a
  -- week that looks real.
  insert into public.upcoming_items (user_id, title, date, time, type, recurrence, location)
  values
    (demo_id, 'Dentist cleaning',           current_date + 1,  '09:30', 'appointment', null,      'Smile Dental, Suite 200'),
    (demo_id, 'Take out recycling',         current_date + 2,  '19:00', 'task',        'weekly',  null),
    (demo_id, 'Call the pharmacy about refill', current_date,  '12:00', 'task',        null,      null),
    (demo_id, 'Book club',                  current_date + 3,  '18:30', 'event',       'monthly', 'Riverside Library'),
    (demo_id, 'Pay electric bill',          current_date + 5,  '10:00', 'task',        'monthly', null),
    (demo_id, 'Therapy',                    current_date + 6,  '16:00', 'appointment', 'weekly',  'Telehealth'),
    (demo_id, 'Water the plants',           current_date + 1,  '08:00', 'task',        'weekly',  null),
    (demo_id, 'Jordan''s birthday dinner',  current_date + 9,  '19:30', 'event',       null,      'Luigi''s Trattoria'),
    (demo_id, 'Car inspection',             current_date + 13, '11:15', 'appointment', null,      'Main Street Auto'),
    (demo_id, 'Renew library books',        current_date + 4,  '17:00', 'task',        null,      null),
    (demo_id, 'Farmers market',             current_date + 7,  '09:00', 'event',       'weekly',  'Town Square'),
    (demo_id, 'Take vitamins',              current_date,      '08:30', 'task',        'daily',   null);

  -- Morning: leave at 8:15 on weekdays, with one day off coming up.
  insert into public.morning_schedule (user_id, work_days, leave_time)
  values (demo_id, '{1,2,3,4,5}', '08:15');

  insert into public.morning_overrides (user_id, day, kind, leave_time, label)
  values
    (demo_id, current_date + 8, 'off',   null,    'Day off'),
    (demo_id, current_date + 1, 'leave', '09:00', 'Dentist first');

  -- Groceries: the usual items, and what's needed this week.
  insert into public.grocery_defaults (user_id, name, storage, stores)
  values
    (demo_id, 'Eggs',            'Refrigerator',   '{"Trader Joe''s","Aldi"}'),
    (demo_id, 'Oat milk',        'Refrigerator',   '{"Trader Joe''s"}'),
    (demo_id, 'Bananas',         'Fresh produce',  '{"Aldi"}'),
    (demo_id, 'Spinach',         'Fresh produce',  '{}'),
    (demo_id, 'Frozen dumplings','Freezer',        '{"Trader Joe''s"}'),
    (demo_id, 'Rice',            'Shelf-stable',   '{"Aldi"}'),
    (demo_id, 'Peanut butter',   'Shelf-stable',   '{}'),
    (demo_id, 'Olive oil',       'Cooking basics', '{}'),
    (demo_id, 'Garlic powder',   'Seasonings',     '{}'),
    (demo_id, 'Coffee beans',    'Shelf-stable',   '{"Trader Joe''s"}');

  insert into public.grocery_items (user_id, name, storage, stores, needed)
  values
    (demo_id, 'Eggs',             'Refrigerator',   '{"Trader Joe''s","Aldi"}', true),
    (demo_id, 'Bananas',          'Fresh produce',  '{"Aldi"}',                 true),
    (demo_id, 'Frozen dumplings', 'Freezer',        '{"Trader Joe''s"}',        true),
    (demo_id, 'Coffee beans',     'Shelf-stable',   '{"Trader Joe''s"}',        true),
    (demo_id, 'Lemons',           'Fresh produce',  '{}',                       true),
    (demo_id, 'Parmesan',         'Refrigerator',   '{"Aldi"}',                 true),
    (demo_id, 'Cumin',            'Seasonings',     '{}',                       true);

  -- Triage: a brain dump and two goals broken into small steps.
  insert into public.triage_items (user_id, content, created_at)
  values
    (demo_id, 'Look into a standing desk?',                    now() - interval '3 days'),
    (demo_id, 'Ask Sam about the camping weekend',             now() - interval '2 days'),
    (demo_id, 'That podcast episode about sleep',              now() - interval '1 day'),
    (demo_id, 'Return the library DVD before it''s late again', now() - interval '5 hours');

  insert into public.triage_goals (user_id, title, priority)
  values (demo_id, 'Get the spare room usable', 1)
  returning id into goal_id;
  insert into public.triage_tasks (user_id, goal_id, title, sort_order, completed)
  values
    (demo_id, goal_id, 'Pick one corner to start with', 0, true),
    (demo_id, goal_id, 'Fill one donation bag',         1, true),
    (demo_id, goal_id, 'Drop the bag off on Saturday',  2, false),
    (demo_id, goal_id, 'Clear the desk surface',        3, false);

  insert into public.triage_goals (user_id, title, priority)
  values (demo_id, 'Plan the summer trip', 2)
  returning id into goal_id;
  insert into public.triage_tasks (user_id, goal_id, title, sort_order, completed)
  values
    (demo_id, goal_id, 'Choose two possible weekends', 0, false),
    (demo_id, goal_id, 'Check the campsite prices',    1, false),
    (demo_id, goal_id, 'Ask who wants to come',        2, false);

  -- Kitchen: a few simple recipes.
  insert into public.recipes (
    user_id, slug, title, status, difficulty, category, servings,
    prep_time, cook_time, total_time, equipment, tags,
    meal_prep_friendly, freezer_friendly, last_cooked, author, sources,
    ingredients, steps, storage, notes_markdown)
  values
    (demo_id, 'sheet-pan-gnocchi', 'Sheet Pan Gnocchi and Veggies', 'Tested', 'Easy', 'Dinner', '4',
     '10 min', '25 min', '35 min', '{"Sheet pan"}', '{"weeknight","one-pan","vegetarian"}',
     'Yes', 'No', 'Last week', 'SamOS demo', 'Demo recipe',
     '[{"heading":"Main","items":["1 package shelf-stable gnocchi","1 pint cherry tomatoes","1 red onion, cut into wedges","1 zucchini, sliced","2 tbsp olive oil","1 tsp garlic powder","Salt and pepper"]},{"heading":"To finish","items":["Grated parmesan","Fresh basil"]}]',
     '["Heat the oven to 425°F.","Toss everything except the parmesan and basil on a sheet pan.","Roast 20 to 25 minutes, stirring once, until the gnocchi are golden.","Top with parmesan and basil."]',
     '{"refrigerated":"3 days","frozen":"Not recommended","canned":"N/A","room_temperature":"2 hours"}',
     'Low-effort dinner for tired days. Swap in any vegetables that are about to go bad.'),
    (demo_id, 'overnight-oats', 'Peanut Butter Overnight Oats', 'Final', 'Easy', 'Breakfast', '1',
     '5 min', '0 min', '5 min + overnight', '{"Jar with lid"}', '{"no-cook","meal-prep","breakfast"}',
     'Yes', 'No', 'Yesterday', 'SamOS demo', 'Demo recipe',
     '["1/2 cup rolled oats","1/2 cup oat milk","1 tbsp peanut butter","1 tsp maple syrup","1/2 banana, sliced"]',
     '["Stir everything except the banana together in a jar.","Refrigerate overnight.","Top with banana in the morning."]',
     '{"refrigerated":"4 days","frozen":"No","canned":"N/A","room_temperature":"No"}',
     'Make three jars on Sunday for an easy week of breakfasts.'),
    (demo_id, 'dumpling-soup', '10-Minute Dumpling Soup', 'Tested', 'Easy', 'Soup', '2',
     '2 min', '8 min', '10 min', '{"Saucepan"}', '{"quick","comfort"}',
     'No', 'No', 'Two weeks ago', 'SamOS demo', 'Demo recipe',
     '["4 cups broth","12 frozen dumplings","2 handfuls spinach","1 tbsp soy sauce","1 tsp sesame oil","Sliced green onion"]',
     '["Bring the broth to a boil.","Add the dumplings and cook as the package says.","Stir in the spinach, soy sauce and sesame oil.","Top with green onion."]',
     '{"refrigerated":"2 days","frozen":"No","canned":"N/A","room_temperature":"No"}',
     ''),
    (demo_id, 'lemon-garlic-rice', 'Lemon Garlic Rice', 'Generated', 'Easy', 'Sides', '4',
     '5 min', '20 min', '25 min', '{"Pot with lid"}', '{"side","pantry"}',
     'Yes', 'Yes', 'Unknown', 'SamOS demo', 'Demo recipe',
     '["1 cup rice","2 cups broth","1 tbsp butter","1 tsp garlic powder","Zest and juice of 1 lemon"]',
     '["Melt the butter and toast the rice for 1 minute.","Add the broth and garlic powder and bring to a boil.","Cover and simmer 18 minutes.","Stir in the lemon zest and juice."]',
     '{"refrigerated":"4 days","frozen":"3 months","canned":"N/A","room_temperature":"No"}',
     '');

  -- Currently reading (public domain classics, covers from Open Library).
  insert into public.currently_reading (user_id, title, author, cover_url)
  values
    (demo_id, 'Pride and Prejudice', 'Jane Austen',
     'https://covers.openlibrary.org/b/isbn/9780141439518-M.jpg'),
    (demo_id, 'The Hobbit', 'J. R. R. Tolkien',
     'https://covers.openlibrary.org/b/isbn/9780547928227-M.jpg');

  -- Memory Core examples.
  insert into public.samos_memories (user_id, memory)
  values
    (demo_id, 'Prefers reminders the evening before, not the morning of.'),
    (demo_id, 'Grocery runs are usually on Sunday.'),
    (demo_id, 'Likes short, specific next steps instead of big to-do lists.');

  insert into public.samos_personality_settings (user_id, playfulness)
  values (demo_id, 4);
end;
$$;

revoke all on function private.demo_seed(uuid) from public;


-- Clears every demo account and puts the starter data back.
-- pg_cron runs it every night; an admin can also run it by hand.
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

revoke all on function private.demo_reset() from public;
