-- Daily rollups and the monthly uptime report.
begin;
select plan(14);

create temp table ids (k text primary key, v uuid);
create temp table res (k text primary key, v jsonb);
grant all on ids, res to authenticated, anon, cloudpulse_worker;

insert into ids values ('alice', tests.create_user('r-alice@example.com')),
                       ('bob', tests.create_user('r-bob@example.com'));

select tests.login_as((select v from ids where k = 'bob'));
insert into ids values ('org_b', app.create_organization('Bob R', 'bob-r'));
select tests.logout();

select tests.login_as((select v from ids where k = 'alice'));
insert into ids values ('org_a', app.create_organization('Alice R', 'alice-r'));
insert into ids select 'dom', id from app.create_domain((select v from ids where k = 'org_a'), 'reports.example', 'dns_txt');
select app.record_domain_check((select v from ids where k = 'org_a'), (select v from ids where k = 'dom'), true, null);
insert into ids select 'web', id from app.create_monitor((select v from ids where k = 'org_a'),
  '{"name":"Website","type":"http","url":"https://www.reports.example/","host":"www.reports.example","failure_threshold":1,"recovery_threshold":1}');
insert into ids select 'idle', id from app.create_monitor((select v from ids where k = 'org_a'),
  '{"name":"Zeta check","type":"http","url":"https://b.reports.example/","host":"b.reports.example"}');
select tests.logout();

create function pg_temp.check(p uuid, p_ok boolean, ago int, ms int) returns void language plpgsql as $$
declare c record;
begin
  update public.monitors set next_run_at = now() - make_interval(mins => ago), lease_expires_at = null, lease_token = null where id = p;
  set local role cloudpulse_worker;
  select * into c from worker.claim_due_checks(10, 0, 't') where monitor_id = p;
  perform worker.complete_checks(jsonb_build_array(jsonb_build_object(
    'monitor_id', c.monitor_id, 'lease_token', c.lease_token, 'ok', p_ok, 'status_code', case when p_ok then 200 else 503 end,
    'response_ms', ms, 'error_category', case when p_ok then 0 else 5 end)));
  reset role;
end $$;

-- 3 good checks (100, 200, 300 ms) and 1 failure in the current hour: raw data only, nothing rolled up yet.
select pg_temp.check((select v from ids where k = 'web'), true, 4, 100);
select pg_temp.check((select v from ids where k = 'web'), true, 3, 200);
select pg_temp.check((select v from ids where k = 'web'), false, 2, 0);
select pg_temp.check((select v from ids where k = 'web'), true, 1, 300);

select tests.login_as((select v from ids where k = 'alice'));
insert into res select 'live', app.get_monthly_report((select v from ids where k = 'org_a'), current_date)
                         -> 'monitors' -> 0;
select tests.logout();
select is((select v ->> 'checks' || '/' || (v ->> 'failures') || '/' || (v ->> 'uptime_pct') || '/' || (v ->> 'avg_ms') || '/' || (v ->> 'max_ms')
           from res where k = 'live'), '4/1/75.000/200/300', 'report counts raw results not rolled up yet');
select is((select (v ->> 'incidents')::int from res where k = 'live'), 1, 'the auto incident is counted');
select ok((select (v ->> 'downtime_minutes')::numeric >= 0 from res where k = 'live'), 'downtime minutes are reported');

-- Roll up hourly then daily; the numbers must not change or double count.
set local role cloudpulse_worker;
select worker.rollup_hours(now() - interval '3 hours', now() + interval '1 hour') > 0 as hourly_rolled;
insert into res values ('d1', to_jsonb(worker.rollup_days(current_date - 1, current_date + 1))),
                       ('d2', to_jsonb(worker.rollup_days(current_date - 1, current_date + 1))),
                       ('maint', worker.run_report_maintenance());
reset role;
select ok((select v::int >= 1 from res where k = 'd1'), 'daily rollup writes a row');
select ok((select v::int >= 1 from res where k = 'd2'), 'daily rollup is re-runnable');
select ok((select v ? 'daily_rows' from res where k = 'maint'), 'report maintenance runs as the worker');
select is((select checks || '/' || failures || '/' || org_id::text from public.monitor_rollups_daily
           where monitor_id = (select v from ids where k = 'web')),
          '4/1/' || (select v from ids where k = 'org_a')::text, 'daily row matches the raw data and carries org_id');

select tests.login_as((select v from ids where k = 'alice'));
select is((app.get_monthly_report((select v from ids where k = 'org_a'), current_date) -> 'monitors' -> 0 ->> 'checks')::int, 4,
  'report is the same after rollups (no double counting)');
select is((app.get_monthly_report((select v from ids where k = 'org_a'), current_date) -> 'monitors' -> 1 ->> 'uptime_pct'), null,
  'a monitor with no checks has no uptime figure');
select throws_ok($$ select app.get_monthly_report((select v from ids where k = 'org_a'), current_date + 40) $$,
  'P0001', 'VALIDATION', 'future months are refused');
select is((app.get_monthly_report((select v from ids where k = 'org_a'), current_date - 400) -> 'monitors' -> 0 ->> 'checks')::int, 0,
  'a month with no data reports zero checks');
select tests.logout();

-- Tenant isolation
select tests.login_as((select v from ids where k = 'bob'));
select throws_ok($$ select app.get_monthly_report((select v from ids where k = 'org_a'), current_date) $$,
  'P0001', 'NOT_FOUND', 'another org cannot read the report');
select is((select count(*)::int from public.monitor_rollups_daily), 0, 'another org cannot read daily rollups');
select tests.logout();
select tests.login_anon();
select throws_ok($$ select * from public.monitor_rollups_daily $$, '42501', null, 'anon cannot read daily rollups');
select tests.logout();

select * from finish();
rollback;
