-- Role matrix, last-owner protection, invitation lifecycle, and beta limits.
begin;
select plan(26);

create temp table ids (k text primary key, v uuid);
create temp table tokens (k text primary key, v text);
grant all on ids, tokens to authenticated;

insert into ids values ('owner', tests.create_user('owner@example.com')),
                       ('admin', tests.create_user('admin@example.com')),
                       ('viewer', tests.create_user('viewer@example.com')),
                       ('stranger', tests.create_user('stranger@example.com'));

select tests.login_as((select v from ids where k = 'owner'));
insert into ids values ('org', app.create_organization('Acme', 'acme'));

select is((select role::text from public.organization_members
           where org_id = (select v from ids where k = 'org') and user_id = (select v from ids where k = 'owner')),
          'owner', 'creator becomes owner');
select is((select plan_id from public.subscriptions where org_id = (select v from ids where k = 'org')),
          'beta', 'new org is on the beta plan');

insert into tokens select 'admin', token from app.create_invitation((select v from ids where k = 'org'), 'ADMIN@example.com', 'admin');
insert into tokens select 'viewer', token from app.create_invitation((select v from ids where k = 'org'), 'viewer@example.com', 'viewer');
select matches((select v from tokens where k = 'admin'), '^cpi_[A-Za-z0-9_-]{43}$', 'invitation token has the documented format');
select is((select count(*)::int from public.invitations where token_hash = extensions.digest((select v from tokens where k = 'admin'), 'sha256')),
          1, 'only the token hash is stored');
select throws_ok(
  format('select * from app.create_invitation(%L, %L, %L)', (select v from ids where k = 'org'), 'x@example.com', 'owner'),
  'P0001', 'VALIDATION', 'cannot invite as owner');
select throws_ok(
  format('select * from app.create_invitation(%L, %L, %L)', (select v from ids where k = 'org'), 'owner@example.com', 'member'),
  'P0001', 'CONFLICT', 'cannot invite an existing member');
select tests.logout();

-- Wrong person cannot use someone else's invitation
select tests.login_as((select v from ids where k = 'stranger'));
select throws_ok(format('select app.accept_invitation(%L)', (select v from tokens where k = 'admin')),
  'P0001', 'INVITE_INVALID', 'invitation is bound to the invited email');
select throws_ok(format('select app.accept_invitation(%L)', 'cpi_' || repeat('A', 43)),
  'P0001', 'INVITE_INVALID', 'unknown token is rejected');
select tests.logout();

select tests.login_as((select v from ids where k = 'admin'));
select is(app.accept_invitation((select v from tokens where k = 'admin')), (select v from ids where k = 'org'),
  'admin accepts invitation (email matched case-insensitively)');
select throws_ok(format('select app.accept_invitation(%L)', (select v from tokens where k = 'admin')),
  'P0001', 'INVITE_INVALID', 'an invitation cannot be used twice');
select tests.logout();

select tests.login_as((select v from ids where k = 'viewer'));
select lives_ok(format('select app.accept_invitation(%L)', (select v from tokens where k = 'viewer')), 'viewer accepts');

-- Viewer permissions
select is((select count(*)::int from public.organizations), 1, 'viewer can read the organization');
select is((select count(*)::int from public.invitations), 0, 'viewer cannot read invitations');
select is((select count(*)::int from public.audit_logs), 0, 'viewer cannot read audit logs');
select is((select count(*)::int from public.profiles), 3, 'members can see co-member profiles');
select throws_ok(
  format('select * from app.create_invitation(%L, %L, %L)', (select v from ids where k = 'org'), 'z@example.com', 'viewer'),
  'P0001', 'FORBIDDEN', 'viewer cannot invite');
select throws_ok(format('select app.update_organization(%L, %L)', (select v from ids where k = 'org'), 'Renamed'),
  'P0001', 'FORBIDDEN', 'viewer cannot rename');
select tests.logout();

-- Admin permissions
select tests.login_as((select v from ids where k = 'admin'));
select is((select count(*)::int from public.audit_logs), 5, 'admin can read audit logs');
select throws_ok(
  format('select app.set_member_role(%L, %L, %L)', (select v from ids where k = 'org'), (select v from ids where k = 'admin'), 'owner'),
  'P0001', 'FORBIDDEN', 'admin cannot promote to owner');
select throws_ok(
  format('select app.remove_member(%L, %L)', (select v from ids where k = 'org'), (select v from ids where k = 'owner')),
  'P0001', 'FORBIDDEN', 'admin cannot remove the owner');
select lives_ok(
  format('select app.set_member_role(%L, %L, %L)', (select v from ids where k = 'org'), (select v from ids where k = 'viewer'), 'member'),
  'admin can change a viewer to member');
select throws_ok(format('select app.delete_organization(%L, %L)', (select v from ids where k = 'org'), 'acme'),
  'P0001', 'FORBIDDEN', 'admin cannot delete the organization');
select tests.logout();

-- Owner and last-owner protection
select tests.login_as((select v from ids where k = 'owner'));
select throws_ok(
  format('select app.set_member_role(%L, %L, %L)', (select v from ids where k = 'org'), (select v from ids where k = 'owner'), 'admin'),
  'P0001', 'LAST_OWNER', 'last owner cannot demote themselves');
select throws_ok(
  format('select app.remove_member(%L, %L)', (select v from ids where k = 'org'), (select v from ids where k = 'owner')),
  'P0001', 'LAST_OWNER', 'last owner cannot leave');
select throws_ok(format('select app.delete_organization(%L, %L)', (select v from ids where k = 'org'), 'wrong'),
  'P0001', 'VALIDATION', 'deletion requires typing the slug');
select tests.logout();

-- Org limit (max_orgs_per_user = 3)
select tests.login_as((select v from ids where k = 'stranger'));
select app.create_organization('S1', 'stranger-one');
select app.create_organization('S2', 'stranger-two');
select app.create_organization('S3', 'stranger-three');
select throws_ok($$ select app.create_organization('S4', 'stranger-four') $$, 'P0001', 'LIMIT_ORGS',
  'users cannot exceed the organization limit');
select tests.logout();

select * from finish();
rollback;
