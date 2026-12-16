-- Cross-tenant isolation: a member of org A can neither see nor change org B.
begin;
select plan(19);

create temp table ids (k text primary key, v uuid);
grant all on ids to authenticated, anon;

insert into ids values ('alice', tests.create_user('alice@example.com')),
                       ('bob', tests.create_user('bob@example.com'));

select tests.login_as((select v from ids where k = 'alice'));
insert into ids values ('org_a', app.create_organization('Alice Co', 'alice-co'));
select tests.logout();

select tests.login_as((select v from ids where k = 'bob'));
insert into ids values ('org_b', app.create_organization('Bob Co', 'bob-co'));
select tests.logout();

-- Alice's view
select tests.login_as((select v from ids where k = 'alice'));

select results_eq($$ select slug::text from public.organizations $$, array['alice-co'],
  'alice sees only her organization');
select is((select count(*)::int from public.organization_members where org_id = (select v from ids where k = 'org_b')), 0,
  'alice cannot list org B members');
select is((select count(*)::int from public.subscriptions where org_id = (select v from ids where k = 'org_b')), 0,
  'alice cannot read org B subscription');
select is((select count(*)::int from public.audit_logs where org_id = (select v from ids where k = 'org_b')), 0,
  'alice cannot read org B audit logs');
select is((select count(*)::int from public.profiles where id = (select v from ids where k = 'bob')), 0,
  'alice cannot read bob''s profile (no shared org)');
select is((select count(*)::int from public.audit_logs), 1, 'alice sees her own org.created audit entry');

select throws_ok(
  format('select app.update_organization(%L, %L)', (select v from ids where k = 'org_b'), 'Hacked'),
  'P0001', 'NOT_FOUND', 'alice cannot rename org B');
select throws_ok(
  format('select app.delete_organization(%L, %L)', (select v from ids where k = 'org_b'), 'bob-co'),
  'P0001', 'NOT_FOUND', 'alice cannot delete org B');
select throws_ok(
  format('select * from app.create_invitation(%L, %L, %L)', (select v from ids where k = 'org_b'), 'eve@example.com', 'admin'),
  'P0001', 'NOT_FOUND', 'alice cannot invite into org B');
select throws_ok(
  format('select app.remove_member(%L, %L)', (select v from ids where k = 'org_b'), (select v from ids where k = 'bob')),
  'P0001', 'NOT_FOUND', 'alice cannot remove bob from org B');
select throws_ok(
  format('select app.set_member_role(%L, %L, %L)', (select v from ids where k = 'org_b'), (select v from ids where k = 'alice'), 'owner'),
  'P0001', 'NOT_FOUND', 'alice cannot grant herself a role in org B');

select throws_ok(
  format('insert into public.organization_members (org_id, user_id, role) values (%L, %L, %L)',
         (select v from ids where k = 'org_b'), (select v from ids where k = 'alice'), 'owner'),
  '42501', null, 'direct insert into organization_members is denied');
select throws_ok(
  format('update public.organizations set name = %L where id = %L', 'x', (select v from ids where k = 'org_a')),
  '42501', null, 'direct update of organizations is denied, even for the owner');
select throws_ok('delete from public.audit_logs', '42501', null, 'audit logs cannot be deleted by users');
select throws_ok('select * from private.system_settings', '42501', null, 'system settings are not readable');

-- Profile update only touches own row
update public.profiles set display_name = 'Mallory' where id = (select v from ids where k = 'bob');
select tests.logout();
select is((select display_name from public.profiles where id = (select v from ids where k = 'bob')), null,
  'alice cannot update bob''s profile');

-- Anonymous users
select tests.login_anon();
select throws_ok('select count(*) from public.organizations', '42501', null, 'anon cannot read organizations');
select is((select count(*)::int from public.plans), 4, 'anon can read plan definitions');
select tests.logout();

-- Without a JWT, app functions refuse to run
select tests.login_as(null);
select throws_ok($$ select app.create_organization('Nobody', 'nobody') $$, 'P0001', 'UNAUTHENTICATED',
  'create_organization requires a signed-in user');
select tests.logout();

select * from finish();
rollback;
