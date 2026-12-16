-- Phase 4: server agents, metrics ingest, rollups, threshold and offline alerts.

insert into private.system_settings (key, value) values
  ('max_agents', '20'),
  ('agent_upload_interval_s', '300')
on conflict (key) do nothing;

create table public.agents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  token_prefix text not null unique check (token_prefix ~ '^[a-z0-9]{8}$'),
  token_hash bytea not null,
  revoked_at timestamptz,
  last_seen_at timestamptz,
  last_upload_at timestamptz,
  version text check (char_length(version) <= 32),
  hostname text check (char_length(hostname) <= 255),
  os text check (char_length(os) <= 32),
  platform text check (char_length(platform) <= 128),
  arch text check (char_length(arch) <= 32),
  health jsonb,
  last_sample jsonb,
  -- Alert thresholds (null disables that alert).
  cpu_alert_pct smallint default 90 check (cpu_alert_pct between 10 and 100),
  mem_alert_pct smallint default 90 check (mem_alert_pct between 10 and 100),
  disk_alert_pct smallint default 90 check (disk_alert_pct between 10 and 100),
  offline_after_s integer default 900 check (offline_after_s between 600 and 86400),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (org_id, name)
);

create table public.agent_metrics (
  agent_id uuid not null references public.agents (id) on delete cascade,
  ts timestamptz not null,
  cpu_pct real check (cpu_pct between 0 and 100),
  mem_pct real check (mem_pct between 0 and 100),
  mem_used_bytes bigint check (mem_used_bytes >= 0),
  disk_pct real check (disk_pct between 0 and 100),
  net_rx_bps bigint check (net_rx_bps >= 0),
  net_tx_bps bigint check (net_tx_bps >= 0),
  uptime_s bigint check (uptime_s >= 0),
  primary key (agent_id, ts)
);

create table public.agent_metrics_hourly (
  agent_id uuid not null references public.agents (id) on delete cascade,
  hour timestamptz not null,
  samples integer not null,
  cpu_avg real, cpu_max real,
  mem_avg real, mem_max real,
  disk_max real,
  net_rx_avg bigint, net_tx_avg bigint,
  primary key (agent_id, hour)
);

-- Incidents can now belong to an agent. One open incident per agent and rule.
alter table public.incidents add column agent_id uuid references public.agents (id) on delete set null;
alter table public.incidents add column rule text check (rule in ('cpu_high', 'mem_high', 'disk_high', 'offline'));
create unique index incidents_one_open_per_agent_rule on public.incidents (agent_id, rule)
  where status <> 'resolved' and agent_id is not null;

do $$
declare t text;
begin
  foreach t in array array['agents', 'agent_metrics', 'agent_metrics_hourly'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

grant select (id, org_id, name, token_prefix, revoked_at, last_seen_at, version, hostname, os, platform, arch, health,
              last_sample, cpu_alert_pct, mem_alert_pct, disk_alert_pct, offline_after_s, created_by, created_at)
  on public.agents to authenticated;
grant select on public.agent_metrics, public.agent_metrics_hourly to authenticated;

create policy agents_read on public.agents for select to authenticated
  using (private.has_org_role(org_id, 'viewer'));
create policy agent_metrics_read on public.agent_metrics for select to authenticated
  using (exists (select 1 from public.agents a where a.id = agent_id and private.has_org_role(a.org_id, 'viewer')));
create policy agent_hourly_read on public.agent_metrics_hourly for select to authenticated
  using (exists (select 1 from public.agents a where a.id = agent_id and private.has_org_role(a.org_id, 'viewer')));

-- ---------------------------------------------------------------------------
-- Agent incidents
-- ---------------------------------------------------------------------------
create function private.open_agent_incident(p_agent public.agents, p_rule text, p_cause text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  insert into public.incidents (org_id, agent_id, rule, title, auto, cause, severity)
  values (p_agent.org_id, p_agent.id, p_rule,
          left(p_agent.name || case p_rule when 'offline' then ' is offline' when 'cpu_high' then ': high CPU'
                                         when 'mem_high' then ': high memory' else ': disk almost full' end, 200),
          true, left(p_cause, 200), case when p_rule in ('offline', 'disk_high') then 'major' else 'minor' end::public.incident_severity)
  on conflict (agent_id, rule) where status <> 'resolved' and agent_id is not null do nothing
  returning id into v_id;
  if v_id is null then return null; end if;
  perform private.incident_event(v_id, p_agent.org_id, 'opened', p_cause);
  perform private.enqueue_notifications(v_id, 'incident_opened');
  return v_id;
end $$;
revoke all on function private.open_agent_incident(public.agents, text, text) from public;

create function private.resolve_agent_incident(p_agent public.agents, p_rule text, p_body text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  update public.incidents set status = 'resolved', resolved_at = now()
  where agent_id = p_agent.id and rule = p_rule and status <> 'resolved' and auto
  returning id into v_id;
  if v_id is null then return; end if;
  perform private.incident_event(v_id, p_agent.org_id, 'resolved', p_body);
  perform private.enqueue_notifications(v_id, 'incident_resolved');
end $$;
revoke all on function private.resolve_agent_incident(public.agents, text, text) from public;

-- Agent alerts go only to channels that are not limited to specific monitors.
create or replace function private.enqueue_notifications(p_incident uuid, p_event text)
returns int language plpgsql security definer set search_path = '' as $$
declare
  i public.incidents;
  v_monitor public.monitors;
  v_agent_name text;
  v_org_name text;
  v_count int := 0;
  ch record;
begin
  select * into i from public.incidents where id = p_incident;
  if i.id is null then return 0; end if;
  if i.monitor_id is not null then select * into v_monitor from public.monitors where id = i.monitor_id; end if;
  if i.agent_id is not null then select name into v_agent_name from public.agents where id = i.agent_id; end if;
  select name into v_org_name from public.organizations where id = i.org_id;

  for ch in
    select c.id from public.notification_channels c
    where c.org_id = i.org_id and c.enabled and p_event = any (c.notify_on)
      and (c.type = 'discord' or c.telegram_chat_id is not null)
      and (c.monitor_ids is null or i.monitor_id = any (c.monitor_ids))
  loop
    if p_event = 'incident_opened' and coalesce(i.monitor_id, i.agent_id) is not null and exists (
      select 1 from public.notification_deliveries d
      join public.incidents di on di.id = d.incident_id
      where d.channel_id = ch.id and d.event = 'incident_opened' and d.created_at > now() - interval '15 minutes'
        and ((i.monitor_id is not null and d.monitor_id = i.monitor_id)
             or (i.agent_id is not null and di.agent_id = i.agent_id and di.rule = i.rule))) then
      continue;
    end if;
    insert into public.notification_deliveries (org_id, channel_id, incident_id, monitor_id, event, dedupe_key, payload)
    values (i.org_id, ch.id, i.id, i.monitor_id, p_event, ch.id || ':' || p_event || ':' || i.id,
            jsonb_build_object(
              'event', p_event,
              'org_name', v_org_name,
              'incident_id', i.id,
              'org_id', i.org_id,
              'title', i.title,
              'severity', i.severity,
              'cause', i.cause,
              'monitor_name', coalesce(v_monitor.name, v_agent_name),
              'monitor_host', v_monitor.host::text,
              'agent_rule', i.rule,
              'started_at', i.started_at,
              'resolved_at', i.resolved_at))
    on conflict (dedupe_key) do nothing;
    if found then v_count := v_count + 1; end if;
  end loop;
  return v_count;
end $$;

-- ---------------------------------------------------------------------------
-- Agent management (admin)
-- ---------------------------------------------------------------------------
create function app.create_agent(p_org uuid, p_name text)
returns table (id uuid, token text)
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_prefix text; v_secret text;
begin
  perform private.require_role(p_org, 'admin');
  if (select count(*) from public.agents a where a.org_id = p_org and a.revoked_at is null) >= private.plan_limit(p_org, 'agents', 1) then
    perform private.fail('LIMIT_AGENTS', format('Your plan allows %s agents.', private.plan_limit(p_org, 'agents', 1)));
  end if;
  if (select count(*) from public.agents a where a.revoked_at is null) >= private.setting_int('max_agents', 20) then
    perform private.fail('GLOBAL_CAPACITY', 'The beta has no free agent slots right now.');
  end if;
  v_prefix := lower(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 8));
  v_secret := rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  insert into public.agents (org_id, name, token_prefix, token_hash, created_by)
  values (p_org, p_name, v_prefix, extensions.digest(v_secret, 'sha256'), auth.uid())
  returning agents.id into v_id;
  perform private.audit(p_org, 'agent.created', 'agent', v_id::text, jsonb_build_object('name', p_name));
  return query select v_id, 'cpa_' || v_prefix || '_' || v_secret;
end $$;

create function app.revoke_agent(p_org uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare a public.agents;
begin
  perform private.require_role(p_org, 'admin');
  update public.agents set revoked_at = coalesce(revoked_at, now()) where id = p_id and org_id = p_org returning * into a;
  if a.id is null then perform private.fail('NOT_FOUND', 'Agent not found.'); end if;
  update public.incidents set status = 'resolved', resolved_at = now() where agent_id = p_id and status <> 'resolved';
  perform private.audit(p_org, 'agent.revoked', 'agent', p_id::text);
end $$;

create function app.delete_agent(p_org uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_role(p_org, 'admin');
  update public.incidents set status = 'resolved', resolved_at = coalesce(resolved_at, now())
  where agent_id = p_id and status <> 'resolved';
  delete from public.agents where id = p_id and org_id = p_org;
  if not found then perform private.fail('NOT_FOUND', 'Agent not found.'); end if;
  perform private.audit(p_org, 'agent.deleted', 'agent', p_id::text);
end $$;

-- p_spec: name, cpu_alert_pct, mem_alert_pct, disk_alert_pct, offline_after_s (null disables)
create function app.update_agent(p_org uuid, p_id uuid, p_spec jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_role(p_org, 'admin');
  update public.agents set
    name = coalesce(p_spec ->> 'name', name),
    cpu_alert_pct = case when p_spec ? 'cpu_alert_pct' then (p_spec ->> 'cpu_alert_pct')::smallint else cpu_alert_pct end,
    mem_alert_pct = case when p_spec ? 'mem_alert_pct' then (p_spec ->> 'mem_alert_pct')::smallint else mem_alert_pct end,
    disk_alert_pct = case when p_spec ? 'disk_alert_pct' then (p_spec ->> 'disk_alert_pct')::smallint else disk_alert_pct end,
    offline_after_s = case when p_spec ? 'offline_after_s' then (p_spec ->> 'offline_after_s')::int else offline_after_s end
  where id = p_id and org_id = p_org;
  if not found then perform private.fail('NOT_FOUND', 'Agent not found.'); end if;
  perform private.audit(p_org, 'agent.updated', 'agent', p_id::text, p_spec);
end $$;

-- ---------------------------------------------------------------------------
-- Ingest (called by the API as anon after parsing "Agent cpa_<prefix>_<secret>")
-- Returns: status ('ok' | 'unauthorized' | 'revoked' | 'too_soon'), accepted, duplicates, next_upload_after_s
-- ---------------------------------------------------------------------------
create function app.ingest_agent_metrics(p_prefix text, p_secret text, p_batch jsonb)
returns table (status text, accepted int, duplicates int, next_upload_after_s int)
language plpgsql security definer set search_path = '' as $$
declare
  a public.agents;
  v_interval int := private.setting_int('agent_upload_interval_s', 300);
  v_samples jsonb := coalesce(p_batch -> 'samples', '[]'::jsonb);
  v_total int;
  v_inserted int;
  v_info jsonb := coalesce(p_batch -> 'agent', '{}'::jsonb);
  v_last jsonb;
  v_avg_cpu real;
  v_avg_mem real;
begin
  select * into a from public.agents where token_prefix = p_prefix for update;
  -- Same answer for an unknown prefix and a wrong secret.
  if a.id is null or a.token_hash <> extensions.digest(p_secret, 'sha256') then
    return query select 'unauthorized', 0, 0, v_interval; return;
  end if;
  if a.revoked_at is not null then return query select 'revoked', 0, 0, v_interval; return; end if;
  if a.last_upload_at > now() - interval '50 seconds' then
    return query select 'too_soon', 0, 0, 60; return;
  end if;
  if jsonb_typeof(v_samples) <> 'array' or jsonb_array_length(v_samples) > 30 then
    perform private.fail('VALIDATION', 'A batch holds at most 30 samples.');
  end if;
  v_total := jsonb_array_length(v_samples);

  insert into public.agent_metrics (agent_id, ts, cpu_pct, mem_pct, mem_used_bytes, disk_pct, net_rx_bps, net_tx_bps, uptime_s)
  select a.id, (s ->> 'ts')::timestamptz, (s ->> 'cpu_pct')::real, (s ->> 'mem_pct')::real, (s ->> 'mem_used_bytes')::bigint,
         (s ->> 'disk_pct')::real, (s ->> 'net_rx_bps')::bigint, (s ->> 'net_tx_bps')::bigint, (s ->> 'uptime_s')::bigint
  from jsonb_array_elements(v_samples) s
  where (s ->> 'ts')::timestamptz between now() - interval '24 hours' and now() + interval '5 minutes'
  on conflict (agent_id, ts) do nothing;
  get diagnostics v_inserted = row_count;

  select s into v_last from jsonb_array_elements(v_samples) s order by (s ->> 'ts')::timestamptz desc limit 1;
  update public.agents set
    last_seen_at = now(),
    last_upload_at = now(),
    version = left(v_info ->> 'version', 32),
    hostname = left(v_info ->> 'hostname', 255),
    os = left(v_info ->> 'os', 32),
    platform = left(v_info ->> 'platform', 128),
    arch = left(v_info ->> 'arch', 32),
    health = case when v_info ? 'health' then jsonb_build_object(
      'buffered', (v_info -> 'health' ->> 'buffered')::int,
      'dropped', (v_info -> 'health' ->> 'dropped')::int,
      'last_error', left(v_info -> 'health' ->> 'last_error', 200)) end,
    last_sample = coalesce(v_last, last_sample)
  where id = a.id
  returning * into a;

  -- Back online.
  perform private.resolve_agent_incident(a, 'offline', 'Agent reporting again');

  -- Thresholds on the last 10 minutes (at least 2 samples) to avoid alerting on a single spike.
  select case when count(*) >= 2 then avg(m.cpu_pct) end, case when count(*) >= 2 then avg(m.mem_pct) end
    into v_avg_cpu, v_avg_mem
  from public.agent_metrics m where m.agent_id = a.id and m.ts > now() - interval '10 minutes';
  if a.cpu_alert_pct is not null and v_avg_cpu is not null then
    if v_avg_cpu >= a.cpu_alert_pct then
      perform private.open_agent_incident(a, 'cpu_high', format('CPU averaged %s%% over 10 minutes (alert at %s%%)', round(v_avg_cpu::numeric), a.cpu_alert_pct));
    elsif v_avg_cpu < a.cpu_alert_pct - 5 then
      perform private.resolve_agent_incident(a, 'cpu_high', 'CPU back to normal');
    end if;
  end if;
  if a.mem_alert_pct is not null and v_avg_mem is not null then
    if v_avg_mem >= a.mem_alert_pct then
      perform private.open_agent_incident(a, 'mem_high', format('Memory averaged %s%% over 10 minutes (alert at %s%%)', round(v_avg_mem::numeric), a.mem_alert_pct));
    elsif v_avg_mem < a.mem_alert_pct - 5 then
      perform private.resolve_agent_incident(a, 'mem_high', 'Memory back to normal');
    end if;
  end if;
  if a.disk_alert_pct is not null and (v_last ->> 'disk_pct') is not null then
    if (v_last ->> 'disk_pct')::real >= a.disk_alert_pct then
      perform private.open_agent_incident(a, 'disk_high', format('Disk %s%% full (alert at %s%%)', round((v_last ->> 'disk_pct')::numeric), a.disk_alert_pct));
    elsif (v_last ->> 'disk_pct')::real < a.disk_alert_pct - 2 then
      perform private.resolve_agent_incident(a, 'disk_high', 'Disk usage back below the threshold');
    end if;
  end if;

  return query select 'ok', v_inserted, v_total - v_inserted, v_interval;
end $$;

-- ---------------------------------------------------------------------------
-- Worker: offline detection (every minute) and agent maintenance (hourly)
-- ---------------------------------------------------------------------------
create function worker.check_agents_offline()
returns int language plpgsql security definer set search_path = '' as $$
declare a public.agents; v_n int := 0;
begin
  for a in
    select * from public.agents
    where revoked_at is null and offline_after_s is not null and last_seen_at is not null
      and last_seen_at < now() - make_interval(secs => offline_after_s)
      and not exists (select 1 from public.incidents i where i.agent_id = agents.id and i.rule = 'offline' and i.status <> 'resolved')
    limit 20
  loop
    if private.open_agent_incident(a, 'offline', format('No data since %s UTC', to_char(a.last_seen_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI'))) is not null then
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;

create function worker.run_agent_maintenance()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_rollup int; v_raw int; v_hourly int;
begin
  insert into public.agent_metrics_hourly (agent_id, hour, samples, cpu_avg, cpu_max, mem_avg, mem_max, disk_max, net_rx_avg, net_tx_avg)
  select agent_id, date_trunc('hour', ts), count(*), avg(cpu_pct), max(cpu_pct), avg(mem_pct), max(mem_pct), max(disk_pct),
         avg(net_rx_bps)::bigint, avg(net_tx_bps)::bigint
  from public.agent_metrics
  where ts >= date_trunc('hour', now()) - interval '3 hours' and ts < date_trunc('hour', now())
  group by 1, 2
  on conflict (agent_id, hour) do update set samples = excluded.samples, cpu_avg = excluded.cpu_avg, cpu_max = excluded.cpu_max,
    mem_avg = excluded.mem_avg, mem_max = excluded.mem_max, disk_max = excluded.disk_max,
    net_rx_avg = excluded.net_rx_avg, net_tx_avg = excluded.net_tx_avg;
  get diagnostics v_rollup = row_count;
  delete from public.agent_metrics where ctid in (
    select ctid from public.agent_metrics where ts < now() - make_interval(days => private.setting_int('raw_retention_days', 7)) limit 5000);
  get diagnostics v_raw = row_count;
  delete from public.agent_metrics_hourly where ctid in (
    select ctid from public.agent_metrics_hourly where hour < now() - make_interval(days => private.setting_int('rollup_retention_days', 30)) limit 5000);
  get diagnostics v_hourly = row_count;
  return jsonb_build_object('agent_rollup_rows', v_rollup, 'deleted_agent_metrics', v_raw, 'deleted_agent_hourly', v_hourly);
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'app.create_agent(uuid, text)', 'app.revoke_agent(uuid, uuid)', 'app.delete_agent(uuid, uuid)',
    'app.update_agent(uuid, uuid, jsonb)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function app.ingest_agent_metrics(text, text, jsonb) from public;
grant execute on function app.ingest_agent_metrics(text, text, jsonb) to anon;
revoke all on function worker.check_agents_offline(), worker.run_agent_maintenance() from public;
grant execute on function worker.check_agents_offline(), worker.run_agent_maintenance() to cloudpulse_worker;
