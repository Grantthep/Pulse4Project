-- Domains, monitors, limits, worker leases, idempotent completion and heartbeats.
begin;
select plan(38);

create temp table ids (k text primary key, v uuid);
create temp table toks (k text primary key, v text);
create temp table claims as select null::uuid monitor_id, null::uuid lease_token limit 0;
create temp table res (k text primary key, n int);
grant all on ids, toks, claims, res to authenticated, anon, cloudpulse_worker;

insert into ids values ('alice', tests.create_user('m-alice@example.com')),
                       ('bob', tests.create_user('m-bob@example.com')),
                       ('vic', tests.create_user('m-viewer@example.com'));

-- Bob verifies bob.example
select tests.login_as((select v from ids where k = 'bob'));
insert into ids values ('org_b', app.create_organization('Bob M', 'bob-m'));
insert into ids select 'dom_b', id from app.create_domain((select v from ids where k = 'org_b'), 'bob.example', 'dns_txt');
select app.record_domain_check((select v from ids where k = 'org_b'), (select v from ids where k = 'dom_b'), true, null);
select tests.logout();

select tests.login_as((select v from ids where k = 'alice'));
insert into ids values ('org_a', app.create_organization('Alice M', 'alice-m'));

-- Domain verification gates monitors
select throws_ok(
  format($q$select * from app.create_monitor(%L, '{"name":"x","type":"http","url":"https://bob.example/","host":"bob.example"}')$q$, (select v from ids where k = 'org_a')),
  'P0001', 'DOMAIN_NOT_VERIFIED', 'cannot monitor a domain verified only by another org');
insert into ids select 'dom_a', id from app.create_domain((select v from ids where k = 'org_a'), 'alice.example', 'dns_txt');
insert into ids select 'dom_a2', id from app.create_domain((select v from ids where k = 'org_a'), 'exact.alice.dev', 'http_file');
select throws_ok(
  format($q$select * from app.create_monitor(%L, '{"name":"x","type":"http","url":"https://alice.example/","host":"alice.example"}')$q$, (select v from ids where k = 'org_a')),
  'P0001', 'DOMAIN_NOT_VERIFIED', 'pending domains do not authorize monitors');
select is(app.record_domain_check((select v from ids where k = 'org_a'), (select v from ids where k = 'dom_a'), false, 'TXT record not found'),
  'failed'::public.domain_status, 'failed check marks a pending domain failed');
select is(app.record_domain_check((select v from ids where k = 'org_a'), (select v from ids where k = 'dom_a'), true, null),
  'verified'::public.domain_status, 'successful check verifies');
select is(app.record_domain_check((select v from ids where k = 'org_a'), (select v from ids where k = 'dom_a'), false, 'transient'),
  'verified'::public.domain_status, 'a failed manual re-check does not revoke verification');
select app.record_domain_check((select v from ids where k = 'org_a'), (select v from ids where k = 'dom_a2'), true, null);

insert into ids select 'mon1', id from app.create_monitor((select v from ids where k = 'org_a'),
  '{"name":"Site","type":"http","url":"https://www.alice.example/health","host":"www.alice.example","failure_threshold":2,"recovery_threshold":2}');
select isnt((select v from ids where k = 'mon1'), null, 'dns_txt domain covers subdomains');
select throws_ok(
  format($q$select * from app.create_monitor(%L, '{"name":"y","type":"http","url":"https://sub.exact.alice.dev/","host":"sub.exact.alice.dev"}')$q$, (select v from ids where k = 'org_a')),
  'P0001', 'DOMAIN_NOT_VERIFIED', 'http_file verification covers only the exact host');
select throws_ok(
  format($q$select * from app.create_monitor(%L, '{"name":"z","type":"http","url":"https://evilalice.example/","host":"evilalice.example"}')$q$, (select v from ids where k = 'org_a')),
  'P0001', 'DOMAIN_NOT_VERIFIED', 'suffix match requires a dot boundary');
select throws_ok(
  format($q$select * from app.create_monitor(%L, '{"name":"fast","type":"http","url":"https://alice.example/","host":"alice.example","interval_s":60}')$q$, (select v from ids where k = 'org_a')),
  'P0001', 'VALIDATION', 'intervals below 5 minutes are rejected');

insert into toks select 'hb', heartbeat_token from app.create_monitor((select v from ids where k = 'org_a'), '{"name":"Cron job","type":"heartbeat","interval_s":300}');
select matches((select v from toks where k = 'hb'), '^cph_[A-Za-z0-9_-]{43}$', 'heartbeat token returned once');

-- Plan limit (beta: 5 monitors)
select app.create_monitor((select v from ids where k = 'org_a'), '{"name":"m3","type":"http","url":"https://alice.example/3","host":"alice.example"}');
select app.create_monitor((select v from ids where k = 'org_a'), '{"name":"m4","type":"http","url":"https://alice.example/4","host":"alice.example"}');
select app.create_monitor((select v from ids where k = 'org_a'), '{"name":"m5","type":"keyword","url":"https://alice.example/5","host":"alice.example","keyword":"ok"}');
select throws_ok(
  format($q$select * from app.create_monitor(%L, '{"name":"m6","type":"http","url":"https://alice.example/6","host":"alice.example"}')$q$, (select v from ids where k = 'org_a')),
  'P0001', 'LIMIT_MONITORS', 'plan monitor limit enforced');
select throws_ok(
  format('select app.delete_domain(%L, %L)', (select v from ids where k = 'org_a'), (select v from ids where k = 'dom_a')),
  'P0001', 'CONFLICT', 'cannot delete a domain that monitors use');

-- Column privileges and isolation
select throws_ok('select lease_token from public.monitors', '42501', null, 'lease internals are not readable');
select throws_ok('select heartbeat_token_hash from public.monitors', '42501', null, 'heartbeat token hash is not readable');
select is((select count(*)::int from public.monitors), 5, 'alice sees her 5 monitors');
select is((select count(*)::int from public.verified_domains where org_id = (select v from ids where k = 'org_b')), 0, 'alice cannot see bob''s domains');
select throws_ok('select * from public.worker_runs', '42501', null, 'worker runs are not readable');
select throws_ok($$ select * from worker.claim_due_checks(10, 0, 'evil') $$, '42501', null, 'users cannot call worker functions');
select tests.logout();

-- Global capacity
update private.system_settings set value = to_jsonb((select count(*) from public.monitors where not paused)) where key = 'max_active_monitors';
select tests.login_as((select v from ids where k = 'bob'));
select throws_ok(
  format($q$select * from app.create_monitor(%L, '{"name":"b1","type":"http","url":"https://bob.example/","host":"bob.example"}')$q$, (select v from ids where k = 'org_b')),
  'P0001', 'GLOBAL_CAPACITY', 'global active-monitor cap enforced');
select tests.logout();
update private.system_settings set value = '50' where key = 'max_active_monitors';

-- Viewer cannot create
select tests.login_as((select v from ids where k = 'alice'));
insert into toks select 'inv', token from app.create_invitation((select v from ids where k = 'org_a'), 'm-viewer@example.com', 'viewer');
select tests.logout();
select tests.login_as((select v from ids where k = 'vic'));
select app.accept_invitation((select v from toks where k = 'inv'));
select throws_ok(format('select app.set_monitor_paused(%L, %L, true)', (select v from ids where k = 'org_a'), (select v from ids where k = 'mon1')),
  'P0001', 'FORBIDDEN', 'viewer cannot pause monitors');
select tests.logout();

-- Worker: claim, lease, fencing, idempotency, state machine
update public.monitors set next_run_at = now() - interval '1 second' where id <> (select v from ids where k = 'mon1') and type <> 'heartbeat';
update public.monitors set next_run_at = now() - interval '10 seconds' where id = (select v from ids where k = 'mon1');
set local role cloudpulse_worker;
insert into claims select monitor_id, lease_token from worker.claim_due_checks(1, 0, 'run-1');
reset role;
select is((select monitor_id from claims), (select v from ids where k = 'mon1'), 'claims the most overdue monitor first');
set local role cloudpulse_worker;
insert into res select 'reclaim', count(*) from worker.claim_due_checks(50, 0, 'run-2') c where c.monitor_id = (select v from ids where k = 'mon1');
insert into res select 'wrong_lease', worker.complete_checks(jsonb_build_array(jsonb_build_object('monitor_id', (select v from ids where k = 'mon1'),
  'lease_token', gen_random_uuid(), 'ok', true, 'status_code', 200, 'response_ms', 120)));
insert into res select 'right_lease', worker.complete_checks(jsonb_build_array(jsonb_build_object('monitor_id', (select monitor_id from claims),
  'lease_token', (select lease_token from claims), 'ok', false, 'status_code', 503, 'response_ms', 80, 'error_category', 5)));
insert into res select 'replay', worker.complete_checks(jsonb_build_array(jsonb_build_object('monitor_id', (select monitor_id from claims),
  'lease_token', (select lease_token from claims), 'ok', false)));
reset role;
select is((select n from res where k = 'reclaim'), 0, 'a leased monitor is not claimed again');
select is((select n from res where k = 'wrong_lease'), 0, 'a wrong lease token is ignored');
select is((select n from res where k = 'right_lease'), 1, 'completion with the right lease token is recorded');
select is((select n from res where k = 'replay'), 0, 'replaying a completion after release is ignored');

select is((select count(*)::int from public.check_results where monitor_id = (select v from ids where k = 'mon1')), 1, 'exactly one result stored');
select is((select state::text from public.monitors where id = (select v from ids where k = 'mon1')), 'pending', 'one failure below threshold keeps state');
select ok((select next_run_at > now() + interval '4 minutes' from public.monitors where id = (select v from ids where k = 'mon1')), 'schedule advanced by the interval');

-- Second failure -> down
update public.monitors set next_run_at = now() - interval '1 second' where id = (select v from ids where k = 'mon1');
delete from claims;
set local role cloudpulse_worker;
insert into claims select monitor_id, lease_token from worker.claim_due_checks(10, 0, 'run-3') where monitor_id = (select v from ids where k = 'mon1');
select worker.complete_checks(jsonb_build_array(jsonb_build_object('monitor_id', (select monitor_id from claims), 'lease_token', (select lease_token from claims), 'ok', false, 'error_category', 1)));
reset role;
select is((select state::text from public.monitors where id = (select v from ids where k = 'mon1')), 'down', 'reaching the failure threshold marks the monitor down');

-- Lease expiry: a crashed run's monitor is re-claimed; its late completion is fenced off
update public.monitors set next_run_at = now() - interval '1 second' where id = (select v from ids where k = 'mon1');
delete from claims;
set local role cloudpulse_worker;
insert into claims select monitor_id, lease_token from worker.claim_due_checks(10, 0, 'crashed') where monitor_id = (select v from ids where k = 'mon1');
reset role;
update public.monitors set lease_expires_at = now() - interval '1 second' where id = (select v from ids where k = 'mon1');
set local role cloudpulse_worker;
insert into res select 'rescue', count(*) from worker.claim_due_checks(10, 0, 'rescuer') where monitor_id = (select v from ids where k = 'mon1');
insert into res select 'late', worker.complete_checks(jsonb_build_array(jsonb_build_object('monitor_id', (select monitor_id from claims), 'lease_token', (select lease_token from claims), 'ok', true)));
reset role;
select is((select n from res where k = 'rescue'), 1, 'an expired lease is re-claimed');
select is((select n from res where k = 'late'), 0, 'the crashed run''s late completion is rejected');

-- Recovery needs recovery_threshold successes
create function pg_temp.succeed(p uuid, ago int) returns void language plpgsql as $$
declare c record;
begin
  update public.monitors set next_run_at = now() - make_interval(mins => ago), lease_expires_at = null, lease_token = null where id = p;
  set local role cloudpulse_worker;
  select * into c from worker.claim_due_checks(10, 0, 'ok-run') where monitor_id = p;
  perform worker.complete_checks(jsonb_build_array(jsonb_build_object('monitor_id', c.monitor_id, 'lease_token', c.lease_token, 'ok', true, 'status_code', 200)));
  reset role;
end $$;
select pg_temp.succeed((select v from ids where k = 'mon1'), 30);
select is((select state::text from public.monitors where id = (select v from ids where k = 'mon1')), 'down', 'one success does not recover a down monitor');
select pg_temp.succeed((select v from ids where k = 'mon1'), 31);
select is((select state::text from public.monitors where id = (select v from ids where k = 'mon1')), 'up', 'recovery threshold reached: up');

-- Pause stops claiming
select tests.login_as((select v from ids where k = 'alice'));
select app.set_monitor_paused((select v from ids where k = 'org_a'), (select v from ids where k = 'mon1'), true);
select tests.logout();
update public.monitors set next_run_at = now() - interval '1 second' where id = (select v from ids where k = 'mon1');
set local role cloudpulse_worker;
insert into res select 'paused', count(*) from worker.claim_due_checks(50, 0, 'x') where monitor_id = (select v from ids where k = 'mon1');
reset role;
select is((select n from res where k = 'paused'), 0, 'paused monitors are not claimed');

-- Kill switch
update private.system_settings set value = 'false' where key = 'monitoring_enabled';
update public.monitors set next_run_at = now() - interval '1 second', lease_expires_at = null;
set local role cloudpulse_worker;
insert into res select 'kill', count(*) from worker.claim_due_checks(50, 0, 'x');
reset role;
select is((select n from res where k = 'kill'), 0, 'kill switch stops all claims');
update private.system_settings set value = 'true' where key = 'monitoring_enabled';

-- Heartbeats
select tests.login_anon();
select is(app.record_heartbeat((select v from toks where k = 'hb')), 'ok', 'heartbeat ping accepted');
select is(app.record_heartbeat((select v from toks where k = 'hb')), 'rate_limited', 'second ping within 4 minutes is rate limited');
select is(app.record_heartbeat('cph_' || repeat('x', 43)), 'not_found', 'unknown heartbeat token');
select tests.logout();

select * from finish();
rollback;
