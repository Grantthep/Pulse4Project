-- Server agents: tokens, ingest, idempotent replay, thresholds, offline detection, rollups.
begin;
select plan(30);

create temp table ids (k text primary key, v uuid);
create temp table toks (k text primary key, v text);
create temp table res (k text primary key, v text);
grant all on ids, toks, res to authenticated, anon, cloudpulse_worker;

insert into ids values ('alice', tests.create_user('ag-alice@example.com')),
                       ('bob', tests.create_user('ag-bob@example.com')),
                       ('vic', tests.create_user('ag-viewer@example.com'));

select tests.login_as((select v from ids where k = 'bob'));
insert into ids values ('org_b', app.create_organization('Bob A', 'bob-a'));
select tests.logout();

select tests.login_as((select v from ids where k = 'alice'));
insert into ids values ('org_a', app.create_organization('Alice A', 'alice-a'));
insert into toks select 'inv', token from app.create_invitation((select v from ids where k = 'org_a'), 'ag-viewer@example.com', 'viewer');
insert into ids select 'ch', id from app.create_channel((select v from ids where k = 'org_a'), 'discord', 'Ops', 'v1:ct', '…abcd', null, null);
insert into toks select 'agent', token from app.create_agent((select v from ids where k = 'org_a'), 'web-1');
insert into ids select 'agent', id from public.agents where name = 'web-1';
select tests.logout();

select tests.login_as((select v from ids where k = 'vic'));
select app.accept_invitation((select v from toks where k = 'inv'));
select tests.logout();

-- Helpers
create function pg_temp.prefix() returns text language sql as $$ select split_part((select v from toks where k = 'agent'), '_', 2) $$;
create function pg_temp.secret() returns text language sql as $$
  select substr((select v from toks where k = 'agent'), length('cpa_' || pg_temp.prefix() || '_') + 1) $$;
create function pg_temp.samples(n int, cpu real, disk real, start_mins int) returns jsonb language sql as $$
  select jsonb_build_object('agent', jsonb_build_object('version', '0.4.0', 'hostname', 'web-1', 'os', 'linux', 'arch', 'amd64',
           'health', jsonb_build_object('buffered', n, 'dropped', 0)),
         'samples', coalesce(jsonb_agg(jsonb_build_object('ts', now() - make_interval(mins => start_mins - g), 'cpu_pct', cpu,
           'mem_pct', 40, 'mem_used_bytes', 1000, 'disk_pct', disk, 'net_rx_bps', 10, 'net_tx_bps', 20, 'uptime_s', 3600)), '[]'))
  from generate_series(0, n - 1) g $$;
-- Ingest as anon; resets the per-agent rate limit first so tests can upload repeatedly in one transaction.
create function pg_temp.ingest(p_batch jsonb, p_secret text default null) returns text language plpgsql as $$
declare r record;
begin
  update public.agents set last_upload_at = null where id = (select v from ids where k = 'agent');
  perform tests.login_anon();
  select * into r from app.ingest_agent_metrics(pg_temp.prefix(), coalesce(p_secret, pg_temp.secret()), p_batch);
  perform tests.logout();
  return r.status || ':' || r.accepted || ':' || r.duplicates;
end $$;

-- Token format and storage
select matches((select v from toks where k = 'agent'), '^cpa_[a-z0-9]{8}_[A-Za-z0-9_-]{43}$', 'agent token is cpa_<prefix>_<secret>');
select is((select count(*)::int from public.agents where token_hash = extensions.digest(pg_temp.secret(), 'sha256')), 1, 'only the hash is stored');

-- Plan limit: beta allows one agent
select tests.login_as((select v from ids where k = 'alice'));
select throws_ok($$ select app.create_agent((select v from ids where k = 'org_a'), 'web-2') $$, 'P0001', 'LIMIT_AGENTS', 'plan limit on agents');
select tests.logout();

-- Roles
select tests.login_as((select v from ids where k = 'vic'));
select throws_ok($$ select app.create_agent((select v from ids where k = 'org_a'), 'x') $$, 'P0001', 'FORBIDDEN', 'viewer cannot create agents');
select is((select count(*)::int from public.agents), 1, 'viewer can list the org agents');
select throws_ok($$ select token_hash from public.agents $$, '42501', null, 'token hash is not readable');
select tests.logout();
select tests.login_as((select v from ids where k = 'bob'));
select is((select count(*)::int from public.agents), 0, 'other org cannot see the agent');
select throws_ok($$ select app.revoke_agent((select v from ids where k = 'org_a'), (select v from ids where k = 'agent')) $$,
  'P0001', 'NOT_FOUND', 'other org cannot revoke (and cannot tell it exists)');
select tests.logout();

-- Auth
select is(pg_temp.ingest(pg_temp.samples(1, 10, 50, 30), 'wrong-secret'), 'unauthorized:0:0', 'wrong secret is refused');
select tests.login_anon();
select is((select status from app.ingest_agent_metrics('zzzzzzzz', 'x', '{}')), 'unauthorized', 'unknown prefix gets the same answer');
select throws_ok($$ select * from public.agent_metrics $$, '42501', null, 'anon cannot read metrics');
select tests.logout();

-- Ingest and idempotent replay
select is(pg_temp.ingest(pg_temp.samples(5, 10, 50, 30)), 'ok:5:0', 'a batch is accepted');
select is(pg_temp.ingest(pg_temp.samples(5, 10, 50, 30)), 'ok:0:5', 'a replayed batch creates no duplicates');
select is((select count(*)::int from public.agent_metrics), 5, 'five rows stored');
select is((select hostname || '/' || os || '/' || version from public.agents), 'web-1/linux/0.4.0', 'agent info recorded');
select is(pg_temp.ingest(jsonb_build_object('samples', jsonb_build_array(jsonb_build_object('ts', now() - interval '3 days', 'cpu_pct', 1)))),
  'ok:0:1', 'samples older than 24h are dropped');
select throws_ok($$ select pg_temp.ingest(pg_temp.samples(31, 10, 50, 40)) $$, 'P0001', 'VALIDATION', 'batches over 30 samples are refused');
select throws_ok($$ select pg_temp.ingest(pg_temp.samples(1, 150, 50, 40)) $$, '23514', null, 'out-of-range values are refused');

-- Rate limit
select tests.login_anon();
select is((select status from app.ingest_agent_metrics(pg_temp.prefix(), pg_temp.secret(), pg_temp.samples(1, 10, 50, 1))), 'too_soon',
  'uploads closer than 50 seconds are refused');
select tests.logout();

-- Thresholds
select length(pg_temp.ingest(pg_temp.samples(3, 97, 50, 3))) > 0 as ingested;
select is((select count(*)::int from public.incidents where agent_id = (select v from ids where k = 'agent') and rule = 'cpu_high' and status <> 'resolved'),
  1, 'sustained high CPU opens an incident');
select is((select count(*)::int from public.notification_deliveries where payload ->> 'agent_rule' = 'cpu_high'), 1, 'and queues an alert');
select length(pg_temp.ingest(pg_temp.samples(3, 98, 50, 3))) > 0 as ingested;
select is((select count(*)::int from public.incidents where rule = 'cpu_high'), 1, 'still high: no second incident');
select length(pg_temp.ingest(pg_temp.samples(3, 95, 96, 3))) > 0 as ingested;
select is((select count(*)::int from public.incidents where rule = 'disk_high' and status <> 'resolved'), 1, 'full disk opens an incident');
delete from public.agent_metrics;
select length(pg_temp.ingest(pg_temp.samples(3, 20, 50, 3))) > 0 as ingested;
select is((select count(*)::int from public.incidents where status <> 'resolved'), 0, 'normal values resolve CPU and disk incidents');

-- Offline detection
update public.agents set last_seen_at = now() - interval '20 minutes';
set local role cloudpulse_worker;
insert into res select 'offline1', worker.check_agents_offline()::text;
insert into res select 'offline2', worker.check_agents_offline()::text;
reset role;
select is((select v from res where k = 'offline1'), '1', 'silent agent is reported offline');
select is((select v from res where k = 'offline2'), '0', 'offline is reported once');
select length(pg_temp.ingest(pg_temp.samples(1, 20, 50, 1))) > 0 as ingested;
select is((select count(*)::int from public.incidents where rule = 'offline' and status <> 'resolved'), 0, 'reporting again resolves offline');

-- Rollups and retention
insert into public.agent_metrics (agent_id, ts, cpu_pct, mem_pct, disk_pct)
select (select v from ids where k = 'agent'), date_trunc('hour', now()) - interval '2 hours' + make_interval(mins => g), g, 50, 60
from generate_series(0, 59) g;
insert into public.agent_metrics (agent_id, ts, cpu_pct) values ((select v from ids where k = 'agent'), now() - interval '9 days', 1);
set local role cloudpulse_worker;
insert into res select 'maint', worker.run_agent_maintenance()::text;
reset role;
select is((select samples || '/' || cpu_max::int from public.agent_metrics_hourly where hour = date_trunc('hour', now()) - interval '2 hours'),
  '60/59', 'hourly rollup aggregates the raw samples');
select is((select count(*)::int from public.agent_metrics where ts < now() - interval '8 days'), 0, 'raw metrics past retention are deleted');

-- Revocation stops ingest
select tests.login_as((select v from ids where k = 'alice'));
select app.revoke_agent((select v from ids where k = 'org_a'), (select v from ids where k = 'agent'));
select tests.logout();
select is(pg_temp.ingest(pg_temp.samples(1, 20, 50, 1)), 'revoked:0:0', 'a revoked token stops ingest');

select * from finish();
rollback;
