-- Creates the public demo user (run once). The password is public on
-- purpose; private.protect_demo_login() stops visitors from changing it.
do $$
declare
  demo_email constant text := 'demo.samos@example.com';
  demo_id uuid := gen_random_uuid();
begin
  if exists (select 1 from auth.users where email = demo_email) then
    raise notice 'The demo user already exists.';
    return;
  end if;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new,
    email_change, email_change_token_current, phone_change,
    phone_change_token, reauthentication_token,
    is_sso_user, is_anonymous)
  values (
    '00000000-0000-0000-0000-000000000000', demo_id,
    'authenticated', 'authenticated', demo_email,
    extensions.crypt('try-samos-hub', extensions.gen_salt('bf')),
    now(),
    '{"provider": "email", "providers": ["email"], "demo": true}',
    '{}', now(), now(),
    '', '', '', '', '', '', '', '',
    false, false);

  insert into auth.identities (
    provider_id, user_id, identity_data, provider,
    last_sign_in_at, created_at, updated_at)
  values (
    demo_id::text, demo_id,
    jsonb_build_object('sub', demo_id::text, 'email', demo_email,
                       'email_verified', true, 'phone_verified', false),
    'email', now(), now(), now());

  raise notice 'Created demo user %', demo_id;
end;
$$;
