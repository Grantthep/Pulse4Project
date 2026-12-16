-- Status pages (privacy), maintenance windows, API keys, usage.
begin;
select plan(41);

create temp table ids (k text primary key, v uuid);
create temp table toks (k text primary key, v text);
create temp table res (k text primary key, v jsonb);
grant all on ids, toks, res to authenticated, anon, cloudpulse_worker;

insert into ids values ('alice', tests.create_user('s-alice@example.com')),
                       ('bob', tests.create_user('s-bob@example.com')),
                       ('mem', tests.create_user('s-member@example.com'));

select tests.login_as((select v from ids where k = 'bob'));
insert into ids values ('org_b', app.create_organization('Bob S', 'bob-s'));
select tests.logout();

select tests.login_as((select v from ids where k = 'alice'));
insert into ids values ('org_a', app.create_organization('Alice S', 'alice-s'));
insert into ids select 'dom', id from app.create_domain((select v from ids where k = 'org_a'), 'secret-internal.example', 'dns_txt');
select app.record_domain_check((select v from ids where k = 'org_a'), (select v from ids where k = 'dom'), true, null);
insert into ids select 'api', id from app.create_monitor((select v from ids where k = 'org_a'),
  '{"name":"Internal API name","type":"http","url":"https://api.secret-internal.example/health?token=abc","host":"api.secret-internal.example","failure_threshold":1,"recovery_threshold":1}');
insert into ids select 'hidden', id from app.create_monitor((select v from ids where k = 'org_a'),
  '{"name":"Hidden admin panel","type":"http","url":"https://admin.secret-internal.example/","host":"admin.secret-internal.example","failure_threshold":1,"recovery_threshold":1}');
insert into toks select 'inv', token from app.create_invitation((select v from ids where k = 'org_a'), 's-member@example.com', 'member');
select tests.logout();
select tests.login_as((select v from ids where k = 'mem'));
select app.accept_invitation((select v from toks where k = 'inv'));
select tests.logout();

create function pg_temp.check(p uuid, p_ok boolean, ago int) returns void language plpgsql as $$
declare c record;
begin
  update public.monitors set next_run_at = now() - make_interval(mins => ago), lease_expires_at = null, lease_token = null where id = p;
  set local role cloudpulse_worker;
  select * into c from worker.claim_due_checks(10, 0, 't') where monitor_id = p;
  perform worker.complete_checks(jsonb_build_array(jsonb_build_object(
    'monitor_id', c.monitor_id, 'lease_token', c.lease_token, 'ok', p_ok, 'status_code', case when p_ok then 200 else 503 end,
    'response_ms', 123, 'error_category', case when p_ok then 0 else 5 end)));
  reset role;
end $$;

-- ===== Status pages: management =====
select tests.login_as((select v from ids where k = 'mem'));
select throws_ok($$ select app.create_status_page((select v from ids where k = 'org_a'), '{"slug":"x-status","title":"X"}') $$,
  'P0001', 'FORBIDDEN', 'members cannot create status pages');
select tests.logout();

select tests.login_as((select v from ids where k = 'alice'));
insert into ids select 'page', app.create_status_page((select v from ids where k = 'org_a'),
  '{"slug":"alice-status","title":"Alice status","description":"Public status"}');
select throws_ok($$ select app.create_status_page((select v from ids where k = 'org_a'), '{"slug":"second-page","title":"Two"}') $$,
  'P0001', 'LIMIT_STATUS_PAGES', 'beta plan allows one status page');
select throws_ok($$ select app.set_status_page_components((select v from ids where k = 'org_a'), (select v from ids where k = 'page'),
  jsonb_build_array(jsonb_build_object('monitor_id', gen_random_uuid(), 'display_name', 'X'))) $$,
  'P0001', 'VALIDATION', 'components must be monitors of the org');
select is(app.set_status_page_components((select v from ids where k = 'org_a'), (select v from ids where k = 'page'),
  jsonb_build_array(jsonb_build_object('monitor_id', (select v from ids where k = 'api'), 'display_name', 'Public API'))), 1,
  'one component selected');
select tests.logout();

select tests.login_as((select v from ids where k = 'bob'));
select is((select count(*)::int from public.status_pages), 0, 'other org cannot see the status page');
select throws_ok($$ select app.set_status_page_components((select v from ids where k = 'org_a'), (select v from ids where k = 'page'), '[]') $$,
  'P0001', 'NOT_FOUND', 'other org cannot edit components');
select throws_ok($$ select app.set_status_page_components((select v from ids where k = 'org_b'), (select v from ids where k = 'page'), '[]') $$,
  'P0001', 'NOT_FOUND', 'cannot reach another org page through your own org id');
select tests.logout();

-- ===== Public payload: unpublished =====
select tests.login_anon();
select is(app.get_public_status('alice-status'), null, 'unpublished page is not served');
select is(app.get_public_status('nope-nope'), null, 'unknown slug is not served');
select throws_ok($$ select * from public.status_pages $$, '42501', null, 'anon cannot read status page tables');
select tests.logout();

-- Data: failures, an incident with a private and a public note, then publish.
select pg_temp.check((select v from ids where k = 'api'), true, 120);
select pg_temp.check((select v from ids where k = 'api'), false, 60);
select pg_temp.check((select v from ids where k = 'hidden'), false, 60);
select tests.login_as((select v from ids where k = 'alice'));
select app.add_incident_note((select v from ids where k = 'org_a'),
  (select id from public.incidents where monitor_id = (select v from ids where k = 'api')), 'PRIVATE root cause: db password rotated', false);
select app.add_incident_note((select v from ids where k = 'org_a'),
  (select id from public.incidents where monitor_id = (select v from ids where k = 'api')), 'We are investigating errors.', true);
select app.update_status_page((select v from ids where k = 'org_a'), (select v from ids where k = 'page'), '{"published":true}');
select tests.logout();

select tests.login_anon();
insert into res select 'pub', app.get_public_status('ALICE-STATUS');
select tests.logout();

select ok((select v is not null from res where k = 'pub'), 'published page is served (slug is case-insensitive)');
select is((select v ->> 'status' from res where k = 'pub'), 'major_outage', 'overall status reflects the component');
select is((select jsonb_array_length(v -> 'components') from res where k = 'pub'), 1, 'only selected components');
select is((select v -> 'components' -> 0 ->> 'name' from res where k = 'pub'), 'Public API', 'component uses its display name');
select is((select v -> 'components' -> 0 ->> 'uptime_30d' from res where k = 'pub'), '50.000', 'uptime from real check results');
select is((select jsonb_array_length(v -> 'incidents') from res where k = 'pub'), 1, 'incident with a public update is listed');
select is((select v -> 'incidents' -> 0 -> 'updates' -> 0 ->> 'body' from res where k = 'pub'), 'We are investigating errors.',
  'public update is shown');
select is((select jsonb_array_length(v -> 'incidents' -> 0 -> 'updates') from res where k = 'pub'), 1, 'private note is not shown');
-- Privacy: nothing internal anywhere in the payload.
select ok((select position(lower(s) in lower((select v::text from res where k = 'pub'))) = 0
           from unnest(array['secret-internal', 'token=abc', 'https://', 'Internal API name', 'Hidden admin',
                             'HTTP 503', 'Unexpected HTTP status', 'PRIVATE root cause', 's-alice@', '"123"', 'response_ms',
                             'status_code', 'monitor_id', 'org_id']) s
           order by 1 limit 1), 'payload has no URL, host, internal name, error text, private note, email, timings or ids');
select ok(not exists (select 1 from res, jsonb_each(v) e where k = 'pub' and e.key ~ 'id$'), 'no *id keys at the top level');
select ok((select v::text !~ '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' from res where k = 'pub'),
  'no UUIDs anywhere in the payload');

-- ===== Maintenance =====
select tests.login_as((select v from ids where k = 'mem'));
insert into ids select 'mw', app.create_maintenance((select v from ids where k = 'org_a'), jsonb_build_object(
  'title', 'Database upgrade', 'starts_at', now() - interval '1 minute', 'ends_at', now() + interval '1 hour',
  'monitor_ids', jsonb_build_array((select v from ids where k = 'api'))));
select throws_ok($$ select app.create_maintenance((select v from ids where k = 'org_a'), jsonb_build_object(
  'title', 'Too long', 'starts_at', now(), 'ends_at', now() + interval '8 days')) $$, '23514', null, 'windows are at most 7 days');
select throws_ok($$ select app.create_maintenance((select v from ids where k = 'org_a'), jsonb_build_object(
  'title', 'X', 'starts_at', now(), 'ends_at', now() + interval '1 hour', 'monitor_ids', jsonb_build_array(gen_random_uuid()))) $$,
  'P0001', 'VALIDATION', 'maintenance monitors must be in the org');
select tests.logout();
select tests.login_as((select v from ids where k = 'bob'));
select is((select count(*)::int from public.maintenance_windows), 0, 'other org cannot see maintenance');
select tests.logout();

-- Resolve the open incident, then fail again inside the window: no new incident, no alert.
select pg_temp.check((select v from ids where k = 'api'), true, 30);
select pg_temp.check((select v from ids where k = 'api'), false, 20);
select is((select count(*)::int from public.incidents where monitor_id = (select v from ids where k = 'api') and status <> 'resolved'), 0,
  'no incident opens during maintenance');
select is((select state::text from public.monitors where id = (select v from ids where k = 'api')), 'down', 'state is still tracked');
select tests.login_anon();
select is((select app.get_public_status('alice-status') -> 'components' -> 0 ->> 'state'), 'maintenance', 'component shows maintenance');
select is((select jsonb_array_length(app.get_public_status('alice-status') -> 'maintenance')), 1, 'public window listed');
select tests.logout();

-- ===== API keys =====
select tests.login_as((select v from ids where k = 'mem'));
select throws_ok($$ select * from app.create_api_key((select v from ids where k = 'org_a'), 'x', array['read'], null) $$,
  'P0001', 'FORBIDDEN', 'members cannot create API keys');
select tests.logout();
select tests.login_as((select v from ids where k = 'alice'));
insert into toks select 'key', token from app.create_api_key((select v from ids where k = 'org_a'), 'CI', array['read'], null);
select matches((select v from toks where k = 'key'), '^cpk_[a-z0-9]{8}_[A-Za-z0-9_-]{43}$', 'key format');
select throws_ok($$ select * from app.create_api_key((select v from ids where k = 'org_a'), 'x', array['admin'], null) $$,
  '23514', null, 'unknown scopes are refused');
select throws_ok($$ select token_hash from public.api_keys $$, '42501', null, 'key hash is not readable');
select tests.logout();

create function pg_temp.auth(t text) returns text language plpgsql as $$
declare r record;
begin
  perform tests.login_anon();
  select * into r from app.authenticate_api_key(split_part(t, '_', 2), substr(t, length('cpk_' || split_part(t, '_', 2) || '_') + 1));
  perform tests.logout();
  return case when r.org_id is null then 'none' else r.member_role::text || ':' || array_to_string(r.scopes, ',') end;
end $$;
select is(pg_temp.auth((select v from toks where k = 'key')), 'owner:read', 'valid key authenticates as its creator with scopes');
select is(pg_temp.auth(left((select v from toks where k = 'key'), -3) || 'AAA'), 'none', 'wrong secret is refused');
update public.api_keys set expires_at = now() - interval '1 second';
select is(pg_temp.auth((select v from toks where k = 'key')), 'none', 'expired key is refused');
update public.api_keys set expires_at = null;
select tests.login_as((select v from ids where k = 'alice'));
select app.revoke_api_key((select v from ids where k = 'org_a'), (select id from public.api_keys limit 1));
select tests.logout();
select is(pg_temp.auth((select v from toks where k = 'key')), 'none', 'revoked key is refused');

-- The cp_max_role claim (API keys) caps the role inside the database too.
select set_config('request.jwt.claims', json_build_object('sub', (select v from ids where k = 'alice'), 'role', 'authenticated',
  'cp_max_role', 'member')::text, true);
set local role authenticated;
select throws_ok($$ select app.delete_status_page((select v from ids where k = 'org_a'), (select v from ids where k = 'page')) $$,
  'P0001', 'FORBIDDEN', 'an owner acting through a write key is capped at member');
select set_config('request.jwt.claims', json_build_object('sub', (select v from ids where k = 'alice'), 'role', 'authenticated',
  'cp_max_role', 'viewer')::text, true);
select throws_ok($$ select app.create_maintenance((select v from ids where k = 'org_a'), jsonb_build_object(
  'title', 'X', 'starts_at', now(), 'ends_at', now() + interval '1 hour')) $$, 'P0001', 'FORBIDDEN', 'a read key cannot write');
select tests.logout();

-- ===== Usage =====
select tests.login_as((select v from ids where k = 'mem'));
insert into res select 'usage', app.get_usage((select v from ids where k = 'org_a'));
select tests.logout();
select is((select (i ->> 'used')::int from res, jsonb_array_elements(v -> 'items') i where k = 'usage' and i ->> 'key' = 'monitors'), 2,
  'usage counts monitors');
select ok((select (v -> 'activity' ->> 'checks_this_month')::int = 5 from res where k = 'usage'), 'usage counts checks from real results');
select tests.login_as((select v from ids where k = 'bob'));
select throws_ok($$ select app.get_usage((select v from ids where k = 'org_a')) $$, 'P0001', 'NOT_FOUND', 'other org cannot read usage');
select tests.logout();

select * from finish();
rollback;
