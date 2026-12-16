-- Phase 6: daily rollups kept for 400 days, and the monthly uptime report (JSON and CSV in the API).
-- Size (est.): one row per monitor per day, about 100 bytes with its index. At the beta ceiling of
-- 100 active monitors, 400 days is 40,000 rows, roughly 4 MB (est.). See docs/FREE_TIER_BUDGET.md §4.

insert into private.system_settings (key, value) values ('daily_rollup_retention_days', '400')
on conflict (key) do nothing;

create table public.monitor_rollups_daily (
  monitor_id uuid not null references public.monitors (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  day date not null,
  checks integer not null,
  failures integer not null,
  ok_count integer not null,
  sum_ms bigint not null,
  max_ms integer,
  primary key (monitor_id, day)
);
create index monitor_rollups_daily_org on public.monitor_rollups_daily (org_id, day);

alter table public.monitor_rollups_daily enable row level security;
alter table public.monitor_rollups_daily force row level security;
revoke all on public.monitor_rollups_daily from anon, authenticated;
grant select on public.monitor_rollups_daily to authenticated;
create policy rollups_daily_read on public.monitor_rollups_daily for select to authenticated
  using (private.has_org_role(org_id, 'viewer'));

-- Recomputes whole UTC days from the hourly rollups (re-runnable: upsert). Only recent days are passed in,
-- so a day is never recomputed after its hourly rows have been deleted by retention.
create function worker.rollup_days(p_from date, p_to date)
returns int language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  insert into public.monitor_rollups_daily (monitor_id, org_id, day, checks, failures, ok_count, sum_ms, max_ms)
  select h.monitor_id, m.org_id, (h.hour at time zone 'UTC')::date, sum(h.checks)::int, sum(h.failures)::int,
         sum(h.ok_count)::int, sum(h.sum_ms), max(h.max_ms)
  from public.monitor_rollups_hourly h join public.monitors m on m.id = h.monitor_id
  where h.hour >= (p_from::timestamp at time zone 'UTC') and h.hour < ((p_to + 1)::timestamp at time zone 'UTC')
  group by 1, 2, 3
  on conflict (monitor_id, day) do update set
    checks = excluded.checks, failures = excluded.failures, ok_count = excluded.ok_count,
    sum_ms = excluded.sum_ms, max_ms = excluded.max_ms;
  get diagnostics v = row_count;
  return v;
end $$;

-- Hourly, after worker.run_maintenance: today and yesterday (UTC), then retention.
create function worker.run_report_maintenance()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_today date := (now() at time zone 'UTC')::date;
begin
  return jsonb_build_object(
    'daily_rows', worker.rollup_days(v_today - 1, v_today),
    'deleted_daily', private.delete_batch(format(
      'delete from public.monitor_rollups_daily where ctid in (select ctid from public.monitor_rollups_daily where day < current_date - %s limit 5000)',
      private.setting_int('daily_rollup_retention_days', 400))));
end $$;

revoke all on function worker.rollup_days(date, date), worker.run_report_maintenance() from public;
grant execute on function worker.rollup_days(date, date), worker.run_report_maintenance() to cloudpulse_worker;

-- ---------------------------------------------------------------------------
-- Monthly uptime report. p_month is any date in the month (UTC). Per monitor: checks, failures,
-- uptime %, average and max response time (successful checks), incidents started, and downtime
-- minutes (incident time clipped to the month). Data source per day: the daily rollup if present,
-- otherwise hourly rollups, plus raw results for hours not rolled up yet (so the current day is live).
-- ---------------------------------------------------------------------------
create function app.get_monthly_report(p_org uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (date_trunc('month', p_month) + interval '1 month')::date;
  v_start_ts timestamptz := v_start::timestamp at time zone 'UTC';
  v_end_ts timestamptz := v_end::timestamp at time zone 'UTC';
  v_rows jsonb;
begin
  perform private.require_role(p_org, 'viewer');
  if p_month is null or v_start > (now() at time zone 'UTC')::date then
    raise exception 'VALIDATION' using detail = 'month must not be in the future';
  end if;

  with mons as (
    select id, name, type::text as type from public.monitors where org_id = p_org
  ),
  daily as (
    select d.monitor_id, d.day, d.checks, d.failures, d.sum_ms, d.ok_count, d.max_ms
    from public.monitor_rollups_daily d
    where d.org_id = p_org and d.day >= v_start and d.day < v_end
  ),
  hourly as (
    select h.monitor_id, h.checks, h.failures, h.sum_ms, h.ok_count, h.max_ms
    from public.monitor_rollups_hourly h join mons m on m.id = h.monitor_id
    where h.hour >= v_start_ts and h.hour < v_end_ts
      and not exists (select 1 from daily d where d.monitor_id = h.monitor_id
                      and d.day = (h.hour at time zone 'UTC')::date)
  ),
  raw as (
    select r.monitor_id, 1 as checks, case when r.ok then 0 else 1 end as failures,
           case when r.ok then coalesce(r.response_ms, 0) else 0 end as sum_ms,
           case when r.ok then 1 else 0 end as ok_count,
           case when r.ok then r.response_ms end as max_ms
    from public.check_results r join mons m on m.id = r.monitor_id
    where r.scheduled_for >= v_start_ts and r.scheduled_for < v_end_ts
      and not exists (select 1 from public.monitor_rollups_hourly h
                      where h.monitor_id = r.monitor_id and h.hour = date_trunc('hour', r.scheduled_for))
      and not exists (select 1 from daily d where d.monitor_id = r.monitor_id
                      and d.day = (r.scheduled_for at time zone 'UTC')::date)
  ),
  agg as (
    select monitor_id, sum(checks)::bigint as checks, sum(failures)::bigint as failures,
           sum(sum_ms)::bigint as sum_ms, sum(ok_count)::bigint as ok_count, max(max_ms) as max_ms
    from (select monitor_id, checks, failures, sum_ms, ok_count, max_ms from daily
          union all select * from hourly
          union all select * from raw) u
    group by monitor_id
  ),
  inc as (
    select i.monitor_id, count(*) filter (where i.started_at >= v_start_ts) as incidents,
           sum(extract(epoch from (least(coalesce(i.resolved_at, now()), v_end_ts) - greatest(i.started_at, v_start_ts))) / 60.0)
             as downtime_minutes
    from public.incidents i
    where i.org_id = p_org and i.monitor_id is not null and i.auto
      and i.started_at < v_end_ts and coalesce(i.resolved_at, now()) > v_start_ts
    group by i.monitor_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'monitor_id', m.id, 'name', m.name, 'type', m.type,
           'checks', coalesce(a.checks, 0), 'failures', coalesce(a.failures, 0),
           'uptime_pct', case when coalesce(a.checks, 0) = 0 then null
                              else round(100.0 * (a.checks - a.failures) / a.checks, 3) end,
           'avg_ms', case when coalesce(a.ok_count, 0) = 0 then null else round(a.sum_ms::numeric / a.ok_count)::int end,
           'max_ms', a.max_ms,
           'incidents', coalesce(n.incidents, 0),
           'downtime_minutes', coalesce(round(n.downtime_minutes::numeric, 1), 0))
         order by lower(m.name), m.id), '[]'::jsonb)
  into v_rows
  from mons m left join agg a on a.monitor_id = m.id left join inc n on n.monitor_id = m.id;

  return jsonb_build_object(
    'month', to_char(v_start, 'YYYY-MM'),
    'period_start', v_start_ts,
    'period_end', v_end_ts,
    'generated_at', now(),
    'complete', v_end_ts <= now(),
    'monitors', v_rows);
end $$;

revoke all on function app.get_monthly_report(uuid, date) from public;
grant execute on function app.get_monthly_report(uuid, date) to authenticated;
