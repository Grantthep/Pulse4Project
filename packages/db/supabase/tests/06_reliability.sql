-- Incidents, notification outbox, rollups and retention.
begin;
select plan(41);

create temp table ids (k text primary key, v uuid);
create temp table toks (k text primary key, v text);
create temp table res (k text primary key, n bigint);
create temp table claims as select null::uuid monitor_id, null::uuid lease_token limit 0;
create temp table dclaims as select null::bigint id, null::smallint attempts limit 0;
grant all on ids, toks, res, claims, dclaims to authenticated, anon, cloudpulse_worker;

insert into ids values ('alice', tests.create_user('r-alice@example.com')),
                       ('bob', tests.create_user('r-bob@example.com')),
                       ('vic', tests.create_user('r-viewer@example.com'));

select tests.login_as((select v from ids where k = 'bob'));
insert into ids values ('org_b', app.create_organization('Bob R', 'bob-r'));
select tests.logout();

select tests.login_as((select v from ids where k = 'alice'));
insert into ids values ('org_a', app.create_organization('Alice R', 'alice-r'));
insert into ids select 'dom', id from app.create_domain((select v from ids where k = 'org_a'), 'alice.example', 'dns_txt');
select app.record_domain_check((select v from ids where k = 'org_a'), (select v from ids where k = 'dom'), true, null);
insert into ids select 'mon', id from app.create_monitor((select v from ids where k = 'org_a'),
  '{"name":"API","type":"http","url":"https://api.alice.example/","host":"api.alice.example","failure_threshold":1,"recovery_threshold":1}');
insert into ids select 'mon2', id from app.create_monitor((select v from ids where k = 'org_a'),
  '{"name":"Docs","type":"http","url":"https://docs.alice.example/","host":"docs.alice.example","failure_threshold":1,"recovery_threshold":1}');
insert into ids select 'ch_all', id from app.create_channel((select v from ids where k = 'org_a'), 'discord', 'Ops',
  'v1:ciphertext', '…abcd', null, null);
insert into ids select 'ch_api', id from app.create_channel((select v from ids where k = 'org_a'), 'discord', 'API only',
  'v1:ciphertext2', '…efgh', array['incident_opened'], array[(select v from ids where k = 'mon')]);
insert into toks select 'tg', link_code from app.create_channel((select v from ids where k = 'org_a'), 'telegram', 'Phone', null, null, null, null);
insert into toks select 'inv', token from app.create_invitation((select v from ids where k = 'org_a'), 'r-viewer@example.com', 'viewer');
select tests.logout();

select tests.login_as((select v from ids where k = 'vic'));
select app.accept_invitation((select v from toks where k = 'inv'));
select tests.logout();

-- Helper: one check completion through the real worker functions.
create function pg_temp.check(p uuid, p_ok boolean, p_cat int, ago int) returns void language plpgsql as $$
declare c record;
begin
  update public.monitors set next_run_at = now() - make_interval(mins => ago), lease_expires_at = null, lease_token = null where id = p;
  set local role cloudpulse_worker;
  select * into c from worker.claim_due_checks(10, 0, 't') where monitor_id = p;
  perform worker.complete_checks(jsonb_build_array(jsonb_build_object(
    'monitor_id', c.monitor_id, 'lease_token', c.lease_token, 'ok', p_ok, 'status_code', case when p_ok then 200 else 503 end,
    'error_category', p_cat)));
  reset role;
end $$;

-- Telegram link code
select matches((select v from toks where k = 'tg'), '^[A-HJ-NP-Z2-9]{10}$', 'telegram link code is 10 unambiguous characters');
select tests.login_anon();
select is(app.link_telegram_chat('WRONGCODE1', 42, 'x'), null, 'a wrong link code links nothing');
select is(app.link_telegram_chat(lower((select v from toks where k = 'tg')), 4242, 'Alice phone'), 'Phone', 'link code works (case-insensitive)');
select is(app.link_telegram_chat((select v from toks where k = 'tg'), 1, 'again'), null, 'a link code works once');
select tests.logout();

-- Internal errors do not change state
select pg_temp.check((select v from ids where k = 'mon'), false, 10, 100);
select is((select state::text from public.monitors where id = (select v from ids where k = 'mon')), 'pending', 'internal error does not mark the monitor down');
select is((select count(*)::int from public.incidents), 0, 'internal error opens no incident');

-- Down -> incident + notifications
select pg_temp.check((select v from ids where k = 'mon'), false, 5, 95);
select is((select state::text from public.monitors where id = (select v from ids where k = 'mon')), 'down', 'failure marks down');
select is((select count(*)::int from public.incidents where monitor_id = (select v from ids where k = 'mon') and status <> 'resolved'), 1, 'one incident opened');
select is((select cause from public.incidents where monitor_id = (select v from ids where k = 'mon')), 'Unexpected HTTP status (HTTP 503)', 'incident cause is readable');
select is((select count(*)::int from public.notification_deliveries where event = 'incident_opened'), 3,
  'opened alert queued for: all-monitors channel, API-only channel, linked Telegram');
select ok((select payload ->> 'monitor_name' = 'API' and not (payload ? 'url') from public.notification_deliveries limit 1),
  'payload carries the monitor name and no URL');

-- Still down: no second incident
select pg_temp.check((select v from ids where k = 'mon'), false, 5, 90);
select is((select count(*)::int from public.incidents where monitor_id = (select v from ids where k = 'mon')), 1, 'continued failures do not open a second incident');

-- Concurrency guard: a second open incident for the same monitor is impossible
select throws_ok(format($q$insert into public.incidents (org_id, monitor_id, title) values (%L, %L, 'dup')$q$,
  (select v from ids where k = 'org_a'), (select v from ids where k = 'mon')), '23505', null,
  'unique partial index blocks a duplicate open incident');

-- Recovery -> resolve + resolved alert (only channels that subscribe to it)
select pg_temp.check((select v from ids where k = 'mon'), true, 0, 85);
select is((select status::text from public.incidents where monitor_id = (select v from ids where k = 'mon')), 'resolved', 'recovery resolves the incident');
select is((select count(*)::int from public.notification_deliveries where event = 'incident_resolved'), 2, 'resolved alert skips the opened-only channel');

-- Flapping inside 15 minutes: new incident, but the opening alert is in cooldown
select pg_temp.check((select v from ids where k = 'mon'), false, 1, 80);
select is((select count(*)::int from public.incidents where monitor_id = (select v from ids where k = 'mon')), 2, 'a new failure opens a new incident');
select is((select count(*)::int from public.notification_deliveries where event = 'incident_opened'), 3, 'cooldown suppresses repeat opening alerts');

-- The other monitor only reaches all-monitor channels
select pg_temp.check((select v from ids where k = 'mon2'), false, 1, 100);
select is((select count(*)::int from public.notification_deliveries where monitor_id = (select v from ids where k = 'mon2')), 2,
  'monitor filter respected');

-- Visibility
select tests.login_as((select v from ids where k = 'vic'));
select is((select count(*)::int from public.incidents), 3, 'viewer sees incidents');
select is((select count(*)::int from public.notification_channels), 0, 'viewer cannot see channels');
select is((select count(*)::int from public.notification_deliveries), 0, 'viewer cannot see deliveries');
select throws_ok($$ select app.acknowledge_incident((select v from ids where k = 'org_a'), (select id from public.incidents limit 1)) $$,
  'P0001', 'FORBIDDEN', 'viewer cannot acknowledge');
select tests.logout();

select tests.login_as((select v from ids where k = 'alice'));
select throws_ok('select secret_ciphertext from public.notification_channels', '42501', null, 'encrypted secrets are not readable');
select throws_ok('select payload from public.notification_deliveries', '42501', null, 'delivery payloads are not readable');
select is((select count(*)::int from public.notification_channels), 3, 'admin sees channels');
insert into ids select 'inc', id from public.incidents where monitor_id = (select v from ids where k = 'mon2');
select app.acknowledge_incident((select v from ids where k = 'org_a'), (select v from ids where k = 'inc'));
select app.add_incident_note((select v from ids where k = 'org_a'), (select v from ids where k = 'inc'), 'Looking into it', true);
select app.update_incident((select v from ids where k = 'org_a'), (select v from ids where k = 'inc'),
  jsonb_build_object('status', 'identified', 'severity', 'critical', 'assignee_id', (select v from ids where k = 'vic')));
select is((select array_agg(kind order by id) from public.incident_events where incident_id = (select v from ids where k = 'inc')),
  array['opened', 'acknowledged', 'note', 'status', 'severity', 'assigned'], 'timeline records every step');
select throws_ok(format('select app.update_incident(%L, %L, %L)', (select v from ids where k = 'org_a'), (select v from ids where k = 'inc'),
  jsonb_build_object('assignee_id', (select v from ids where k = 'bob'))), 'P0001', 'VALIDATION', 'cannot assign a non-member');
select app.send_test_notification((select v from ids where k = 'org_a'), (select v from ids where k = 'ch_all'));
select throws_ok(format('select app.send_test_notification(%L, %L)', (select v from ids where k = 'org_a'), (select v from ids where k = 'ch_all')),
  'P0001', 'RATE_LIMITED', 'one test message per minute');
select tests.logout();

select tests.login_as((select v from ids where k = 'bob'));
select is((select count(*)::int from public.incidents), 0, 'other org sees no incidents');
select throws_ok(format('select app.add_incident_note(%L, %L, %L, false)', (select v from ids where k = 'org_a'), (select v from ids where k = 'inc'), 'x'),
  'P0001', 'NOT_FOUND', 'other org cannot write to the incident');
select tests.logout();

-- Pausing resolves an open automatic incident
select tests.login_as((select v from ids where k = 'alice'));
select app.set_monitor_paused((select v from ids where k = 'org_a'), (select v from ids where k = 'mon'), true);
select tests.logout();
select is((select count(*)::int from public.incidents where monitor_id = (select v from ids where k = 'mon') and status <> 'resolved'), 0, 'pausing resolves the automatic incident');

-- Delivery worker: claim, retry with retry_after, disable on 404, give up after 5 attempts
set local role cloudpulse_worker;
insert into dclaims select id, attempts from worker.claim_deliveries(10);
reset role;
select is((select count(*)::int from dclaims), 8, 'claims due deliveries (max 10)');
set local role cloudpulse_worker;
insert into res select 'again', count(*) from worker.claim_deliveries(10);
reset role;
select is((select n from res where k = 'again'), 0::bigint, 'claimed deliveries are leased');

set local role cloudpulse_worker;
select worker.complete_deliveries(jsonb_build_array(
  jsonb_build_object('id', (select min(id) from dclaims), 'ok', true),
  jsonb_build_object('id', (select min(id) + 1 from dclaims), 'ok', false, 'error', 'HTTP 429', 'retry_after_s', 600)));
reset role;
select is((select status::text from public.notification_deliveries where id = (select min(id) from dclaims)), 'sent', 'success marks sent');
select ok((select next_attempt_at > now() + interval '9 minutes' and status = 'pending' from public.notification_deliveries where id = (select min(id) + 1 from dclaims)),
  'retry_after longer than the backoff is honoured');

set local role cloudpulse_worker;
select worker.complete_deliveries(jsonb_build_array(
  jsonb_build_object('id', (select min(id) + 2 from dclaims), 'ok', false, 'error', 'Discord webhook deleted (404)', 'disable_channel', true)));
reset role;
select ok((select not enabled and disabled_reason like '%404%' from public.notification_channels c
           join public.notification_deliveries d on d.channel_id = c.id where d.id = (select min(id) + 2 from dclaims)),
  '404 disables the channel with a reason');

update public.notification_deliveries set attempts = 5 where id = (select min(id) + 3 from dclaims);
set local role cloudpulse_worker;
select worker.complete_deliveries(jsonb_build_array(jsonb_build_object('id', (select min(id) + 3 from dclaims), 'ok', false, 'error', 'timeout')));
reset role;
select is((select status::text from public.notification_deliveries where id = (select min(id) + 3 from dclaims)), 'failed', 'gives up after 5 attempts');

-- Rollups (re-runnable) and retention
insert into public.check_results (monitor_id, scheduled_for, checked_at, ok, status_code, response_ms, error_category)
select (select v from ids where k = 'mon2'), date_trunc('hour', now()) - interval '2 hours' + make_interval(mins => i * 5), now(), i <> 3, 200, 100 + i, 0
from generate_series(0, 11) i;
insert into public.check_results (monitor_id, scheduled_for, checked_at, ok, response_ms, error_category)
select (select v from ids where k = 'mon2'), now() - interval '9 days' - make_interval(mins => i), now(), true, 50, 0 from generate_series(1, 20) i;
set local role cloudpulse_worker;
insert into res select 'm1', (worker.run_maintenance() ->> 'deleted_results')::bigint;
select worker.rollup_hours(now() - interval '3 hours', now());
reset role;
select is((select n from res where k = 'm1'), 20::bigint, 'retention removes results older than 7 days');
select is((select checks || '/' || failures || '/' || sum_ms from public.monitor_rollups_hourly
           where monitor_id = (select v from ids where k = 'mon2') and hour = date_trunc('hour', now()) - interval '2 hours'),
  (select count(*) || '/' || count(*) filter (where not ok) || '/' || coalesce(sum(response_ms) filter (where ok), 0)
     from public.check_results where monitor_id = (select v from ids where k = 'mon2')
      and scheduled_for >= date_trunc('hour', now()) - interval '2 hours' and scheduled_for < date_trunc('hour', now()) - interval '1 hour'),
  'rollup matches the raw data and re-running it does not double count');
select ok(exists (select 1 from private.quota_snapshots where day = current_date and metrics ? 'db_bytes'), 'daily quota snapshot recorded');

update private.system_settings set value = 'true' where key = 'degraded_mode';
select tests.login_as((select v from ids where k = 'bob'));
select throws_ok(format($q$select * from app.create_monitor(%L, '{"name":"hb","type":"heartbeat"}')$q$, (select v from ids where k = 'org_b')),
  'P0001', 'GLOBAL_CAPACITY', 'degraded mode refuses new monitors');
select tests.logout();

select * from finish();
rollback;
