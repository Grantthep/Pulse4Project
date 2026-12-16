begin;
-- Shared helpers for pgTAP tests. Loaded first (file order). Lives in schema `tests`.
create schema if not exists tests;

create or replace function tests.create_user(p_email text) returns uuid
language sql as $$
  insert into auth.users (id, email) values (gen_random_uuid(), p_email) returning id
$$;

-- Act as a signed-in user: switch to the `authenticated` role with that user's JWT claims.
create or replace function tests.login_as(p_user uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;

create or replace function tests.login_anon() returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  execute 'set local role anon';
end $$;

create or replace function tests.logout() returns void
language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
end $$;

grant usage on schema tests to anon, authenticated;
grant execute on all functions in schema tests to anon, authenticated;
select plan(1);
select pass('test helpers installed');
select * from finish();
commit;
