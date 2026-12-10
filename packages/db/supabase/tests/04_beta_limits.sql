-- Invitation expiry and the beta user cap.
begin;
select plan(4);

create temp table ids (k text primary key, v uuid);
create temp table tokens (k text primary key, v text);
grant all on ids, tokens to authenticated;

insert into ids values ('owner', tests.create_user('cap-owner@example.com')),
                       ('late', tests.create_user('late@example.com'));
select tests.login_as((select v from ids where k = 'owner'));
insert into ids values ('org', app.create_organization('Cap Co', 'cap-co'));
insert into tokens select 'late', token from app.create_invitation((select v from ids where k = 'org'), 'late@example.com', 'member');
select tests.logout();

update public.invitations set expires_at = now() - interval '1 minute'
where token_hash = extensions.digest((select v from tokens where k = 'late'), 'sha256');
select tests.login_as((select v from ids where k = 'late'));
select throws_ok(format('select app.accept_invitation(%L)', (select v from tokens where k = 'late')),
  'P0001', 'INVITE_INVALID', 'expired invitations are rejected');
select tests.logout();

update private.system_settings set value = to_jsonb((select count(*) from auth.users) + 2) where key = 'max_users';
select lives_ok($$ select tests.create_user('one@example.com') $$, 'sign-up below the cap works');
select lives_ok($$ select tests.create_user('two@example.com') $$, 'sign-up up to the cap works');
select throws_ok($$ select tests.create_user('three@example.com') $$, 'P0001', 'BETA_FULL',
  'sign-up beyond the beta cap is refused');

select * from finish();
rollback;
