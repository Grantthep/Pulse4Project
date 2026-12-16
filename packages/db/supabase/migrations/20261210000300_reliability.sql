-- Phase 3: incidents, notification channels and outbox, hourly rollups, retention, quota snapshots.
-- Same rules as before: RLS forced on every table, users read only, writes through app.* functions,
-- background work through worker.* functions executed by cloudpulse_worker.

create type public.incident_status as enum ('investigating', 'identified', 'monitoring', 'resolved');
create type public.incident_severity as enum ('minor', 'major', 'critical');
create type public.channel_type as enum ('discord', 'telegram');
create type public.delivery_status as enum ('pending', 'sending', 'sent', 'failed');

insert into private.system_settings (key, value) values
  ('notifications_enabled', 'true'),
  ('degraded_mode', 'false'),
  ('raw_retention_days', '7'),
  ('degraded_raw_retention_days', '3'),
  ('rollup_retention_days', '30'),
  ('degraded_db_bytes', '400000000')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Incidents
-- ---------------------------------------------------------------------------
create table public.incidents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  monitor_id uuid references public.monitors (id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  status public.incident_status not null default 'investigating',
  severity public.incident_severity not null default 'major',
  auto boolean not null default false,
  cause text check (char_length(cause) <= 200),
  started_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid references auth.users (id) on delete set null,
  assignee_id uuid references auth.users (id) on delete set null,
  resolved_at timestamptz,
  postmortem text check (char_length(postmortem) <= 20000),
  created_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  check ((status = 'resolved') = (resolved_at is not null))
);
-- At most one open incident per monitor, even when two completions race.
create unique index incidents_one_open_per_monitor on public.incidents (monitor_id) where status <> 'resolved';
create index incidents_org_idx on public.incidents (org_id, started_at desc);

create trigger incidents_touch before update on public.incidents
  for each row execute function private.touch_updated_at();

create table public.incident_events (
  id bigint generated always as identity primary key,
  incident_id uuid not null references public.incidents (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  kind text not null check (kind in ('opened', 'status', 'acknowledged', 'assigned', 'note', 'resolved', 'severity', 'postmortem')),
  body text check (char_length(body) <= 5000),
  public boolean not null default false,
  actor_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index incident_events_incident_idx on public.incident_events (incident_id, id);

-- ---------------------------------------------------------------------------
-- Notification channels and deliveries (outbox)
-- ---------------------------------------------------------------------------
create table public.notification_channels (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  type public.channel_type not null,
  name text not null check (char_length(name) between 1 and 80),
  enabled boolean not null default true,
  notify_on text[] not null default array['incident_opened', 'incident_resolved']
    check (notify_on <@ array['incident_opened', 'incident_resolved']),
  monitor_ids uuid[],                               -- null = every monitor
  -- Discord: the webhook URL, AES-GCM encrypted by the API (key in Worker secrets, never in the DB).
  secret_ciphertext text check (char_length(secret_ciphertext) <= 1024),
  secret_hint text check (char_length(secret_hint) <= 16),
  -- Telegram: linked by sending "/start <code>" to the CloudPulse bot.
  telegram_chat_id bigint,
  telegram_chat_title text check (char_length(telegram_chat_title) <= 128),
  link_code_hash bytea,
  link_expires_at timestamptz,
  disabled_reason text check (char_length(disabled_reason) <= 300),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, name),
  check ((type = 'discord') = (secret_ciphertext is not null))
);
create unique index notification_channels_link_code on public.notification_channels (link_code_hash) where link_code_hash is not null;

create trigger notification_channels_touch before update on public.notification_channels
  for each row execute function private.touch_updated_at();

create table public.notification_deliveries (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  channel_id uuid not null references public.notification_channels (id) on delete cascade,
  incident_id uuid references public.incidents (id) on delete set null,
  monitor_id uuid references public.monitors (id) on delete set null,
  event text not null check (event in ('incident_opened', 'incident_resolved', 'test')),
  dedupe_key text not null unique,
  payload jsonb not null,
  status public.delivery_status not null default 'pending',
  attempts smallint not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_expires_at timestamptz,
  last_error text check (char_length(last_error) <= 300),
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index notification_deliveries_due on public.notification_deliveries (next_attempt_at) where status in ('pending', 'sending');
create index notification_deliveries_org on public.notification_deliveries (org_id, id desc);
create index notification_deliveries_cooldown on public.notification_deliveries (channel_id, monitor_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Rollups and quota snapshots
-- ---------------------------------------------------------------------------
create table public.monitor_rollups_hourly (
  monitor_id uuid not null references public.monitors (id) on delete cascade,
  hour timestamptz not null,
  checks integer not null,
  failures integer not null,
  ok_count integer not null,
  sum_ms bigint not null,
  max_ms integer,
  primary key (monitor_id, hour)
);

create table private.quota_snapshots (
  day date primary key,
  taken_at timestamptz not null default now(),
  metrics jsonb not null
);

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['incidents', 'incident_events', 'notification_channels', 'notification_deliveries', 'monitor_rollups_hourly'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

grant select on public.incidents, public.incident_events, public.monitor_rollups_hourly to authenticated;
grant select (id, org_id, type, name, enabled, notify_on, monitor_ids, secret_hint, telegram_chat_id, telegram_chat_title,
              link_expires_at, disabled_reason, created_by, created_at, updated_at)
  on public.notification_channels to authenticated;
grant select (id, org_id, channel_id, incident_id, monitor_id, event, status, attempts, next_attempt_at, last_error, sent_at, created_at)
  on public.notification_deliveries to authenticated;

create policy incidents_read on public.incidents for select to authenticated
  using (private.has_org_role(org_id, 'viewer'));
create policy incident_events_read on public.incident_events for select to authenticated
  using (private.has_org_role(org_id, 'viewer'));
-- Channel settings and delivery history are visible to admins (they manage them).
create policy channels_read on public.notification_channels for select to authenticated
  using (private.has_org_role(org_id, 'admin'));
create policy deliveries_read on public.notification_deliveries for select to authenticated
  using (private.has_org_role(org_id, 'admin'));
create policy rollups_read on public.monitor_rollups_hourly for select to authenticated
  using (exists (select 1 from public.monitors m where m.id = monitor_id and private.has_org_role(m.org_id, 'viewer')));

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function private.error_text(p_cat smallint) returns text language sql immutable as $$
  select (array['Timed out', 'DNS lookup failed', 'TLS error', 'Connection failed', 'Unexpected HTTP status',
                'Keyword check failed', 'Redirect left the verified domain', 'Too many redirects',
                'Response too large to inspect', 'Internal monitoring error', 'Heartbeat missed',
                'URL not allowed', 'Domain not verified'])[p_cat]
$$;

-- Queues one delivery per matching channel. Opening alerts have a 15-minute cooldown per monitor and channel.
create function private.enqueue_notifications(p_incident uuid, p_event text)
returns int language plpgsql security definer set search_path = '' as $$
declare
  i public.incidents;
  v_monitor public.monitors;
  v_org_name text;
  v_count int := 0;
  ch record;
begin
  select * into i from public.incidents where id = p_incident;
  if i.id is null then return 0; end if;
  if i.monitor_id is not null then select * into v_monitor from public.monitors where id = i.monitor_id; end if;
  select name into v_org_name from public.organizations where id = i.org_id;

  for ch in
    select c.id from public.notification_channels c
    where c.org_id = i.org_id and c.enabled and p_event = any (c.notify_on)
      and (c.type = 'discord' or c.telegram_chat_id is not null)
      and (c.monitor_ids is null or i.monitor_id = any (c.monitor_ids))
  loop
    if p_event = 'incident_opened' and i.monitor_id is not null and exists (
      select 1 from public.notification_deliveries d
      where d.channel_id = ch.id and d.monitor_id = i.monitor_id and d.event = 'incident_opened'
        and d.created_at > now() - interval '15 minutes') then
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
              'monitor_name', v_monitor.name,
              'monitor_host', v_monitor.host::text,
              'started_at', i.started_at,
              'resolved_at', i.resolved_at))
    on conflict (dedupe_key) do nothing;
    if found then v_count := v_count + 1; end if;
  end loop;
  return v_count;
end $$;
revoke all on function private.enqueue_notifications(uuid, text) from public;

create function private.incident_event(p_incident uuid, p_org uuid, p_kind text, p_body text, p_public boolean default false)
returns void language sql security definer set search_path = '' as $$
  insert into public.incident_events (incident_id, org_id, kind, body, public, actor_id)
  values (p_incident, p_org, p_kind, left(p_body, 5000), p_public, (select auth.uid()));
$$;
revoke all on function private.incident_event(uuid, uuid, text, text, boolean) from public;

-- Opens an automatic incident unless one is already open for the monitor (unique partial index).
create function private.open_auto_incident(p_monitor public.monitors, p_cat smallint, p_status smallint)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_cause text;
begin
  v_cause := coalesce(private.error_text(p_cat), 'Check failed')
             || case when p_status is not null then ' (HTTP ' || p_status || ')' else '' end;
  insert into public.incidents (org_id, monitor_id, title, auto, cause, severity)
  values (p_monitor.org_id, p_monitor.id, left(p_monitor.name || ' is down', 200), true, v_cause, 'major')
  on conflict (monitor_id) where status <> 'resolved' do nothing
  returning id into v_id;
  if v_id is null then return null; end if;
  perform private.incident_event(v_id, p_monitor.org_id, 'opened', v_cause);
  perform private.enqueue_notifications(v_id, 'incident_opened');
  return v_id;
end $$;
revoke all on function private.open_auto_incident(public.monitors, smallint, smallint) from public;

create function private.resolve_auto_incident(p_monitor public.monitors)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  update public.incidents set status = 'resolved', resolved_at = now()
  where monitor_id = p_monitor.id and status <> 'resolved' and auto
  returning id into v_id;
  if v_id is null then return null; end if;
  perform private.incident_event(v_id, p_monitor.org_id, 'resolved', 'Monitor recovered');
  perform private.enqueue_notifications(v_id, 'incident_resolved');
  return v_id;
end $$;
revoke all on function private.resolve_auto_incident(public.monitors) from public;

-- ---------------------------------------------------------------------------
-- complete_checks v2: incidents, and internal errors no longer count as downtime.
-- ---------------------------------------------------------------------------
create or replace function worker.complete_checks(p_results jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  m public.monitors;
  v_ok boolean;
  v_degraded boolean;
  v_cat smallint;
  v_status smallint;
  v_inserted int;
  v_failures smallint;
  v_successes smallint;
  v_state public.monitor_state;
  v_done int := 0;
begin
  for r in select * from jsonb_array_elements(p_results) loop
    select * into m from public.monitors
    where id = (r ->> 'monitor_id')::uuid and lease_token = (r ->> 'lease_token')::uuid
    for update;
    continue when m.id is null;

    v_ok := (r ->> 'ok')::boolean;
    v_degraded := coalesce((r ->> 'degraded')::boolean, false) and v_ok;
    v_cat := coalesce((r ->> 'error_category')::smallint, 0);
    v_status := (r ->> 'status_code')::smallint;

    insert into public.check_results (monitor_id, scheduled_for, checked_at, ok, degraded, status_code, response_ms, error_category, colo)
    values (m.id, m.next_run_at, coalesce((r ->> 'checked_at')::timestamptz, now()), v_ok, v_degraded,
            v_status, (r ->> 'response_ms')::int, v_cat, left(r ->> 'colo', 8))
    on conflict (monitor_id, scheduled_for) do nothing;
    get diagnostics v_inserted = row_count;

    if v_inserted = 1 then
      if not v_ok and v_cat = 10 then
        -- Our own failure: record it, but do not move the monitor's state.
        update public.monitors set
          internal_error_streak = internal_error_streak + 1,
          needs_attention = internal_error_streak + 1 >= 5,
          last_checked_at = coalesce((r ->> 'checked_at')::timestamptz, now()),
          last_error_category = v_cat
        where id = m.id;
      else
        v_failures := case when v_ok then 0 else least(m.consecutive_failures + 1, 1000) end;
        v_successes := case when v_ok then least(m.consecutive_successes + 1, 1000) else 0 end;
        v_state := m.state;
        if v_ok then
          if m.state in ('pending', 'up', 'degraded') or v_successes >= m.recovery_threshold then
            v_state := case when v_degraded then 'degraded' else 'up' end;
          end if;
        elsif v_failures >= m.failure_threshold then
          v_state := 'down';
        end if;
        update public.monitors set
          consecutive_failures = v_failures,
          consecutive_successes = v_successes,
          state = v_state,
          state_changed_at = case when v_state <> m.state then now() else state_changed_at end,
          internal_error_streak = 0,
          needs_attention = false,
          last_checked_at = coalesce((r ->> 'checked_at')::timestamptz, now()),
          last_status_code = v_status,
          last_response_ms = (r ->> 'response_ms')::int,
          last_error_category = v_cat
        where id = m.id;

        if v_state = 'down' and m.state <> 'down' then
          perform private.open_auto_incident(m, v_cat, v_status);
        elsif m.state = 'down' and v_state in ('up', 'degraded') then
          perform private.resolve_auto_incident(m);
        end if;
      end if;
    end if;

    update public.monitors set
      next_run_at = greatest(m.next_run_at + make_interval(secs => m.interval_s), now()),
      lease_token = null, lease_owner = null, lease_expires_at = null
    where id = m.id;
    v_done := v_done + 1;
  end loop;
  return v_done;
end $$;

-- A deleted or paused monitor's open automatic incident is resolved so it does not stay open forever.
create or replace function app.set_monitor_paused(p_org uuid, p_id uuid, p_paused boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_m public.monitors;
begin
  perform private.require_role(p_org, 'member');
  select * into v_m from public.monitors where id = p_id and org_id = p_org for update;
  if v_m.id is null then perform private.fail('NOT_FOUND', 'Monitor not found.'); end if;
  if v_m.paused = p_paused then return; end if;
  if not p_paused then
    perform private.check_active_capacity(p_org, p_id);
    perform private.check_monitor_target(p_org, v_m.type, v_m.host::text);
  end if;
  update public.monitors set
    paused = p_paused,
    state = (case when p_paused then 'paused' else 'pending' end)::public.monitor_state,
    state_changed_at = now(),
    consecutive_failures = 0,
    consecutive_successes = 0,
    lease_token = null, lease_owner = null, lease_expires_at = null,
    next_run_at = case when type = 'heartbeat' then now() + make_interval(secs => interval_s) else now() end
  where id = p_id;
  if p_paused then
    update public.incidents set status = 'resolved', resolved_at = now()
    where monitor_id = p_id and status <> 'resolved' and auto;
  end if;
  perform private.audit(p_org, case when p_paused then 'monitor.paused' else 'monitor.resumed' end, 'monitor', p_id::text);
end $$;

-- ---------------------------------------------------------------------------
-- Incidents (app)
-- ---------------------------------------------------------------------------
create function app.create_incident(p_org uuid, p_title text, p_severity public.incident_severity, p_monitor uuid, p_body text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform private.require_role(p_org, 'member');
  if p_monitor is not null and not exists (select 1 from public.monitors where id = p_monitor and org_id = p_org) then
    perform private.fail('NOT_FOUND', 'Monitor not found.');
  end if;
  begin
    insert into public.incidents (org_id, monitor_id, title, severity, created_by)
    values (p_org, p_monitor, p_title, coalesce(p_severity, 'major'), auth.uid())
    returning id into v_id;
  exception when unique_violation then
    perform private.fail('CONFLICT', 'This monitor already has an open incident.');
  end;
  perform private.incident_event(v_id, p_org, 'opened', p_body);
  perform private.audit(p_org, 'incident.created', 'incident', v_id::text, jsonb_build_object('title', p_title));
  perform private.enqueue_notifications(v_id, 'incident_opened');
  return v_id;
end $$;

-- p_spec: title, severity, status, assignee_id (null to clear)
create function app.update_incident(p_org uuid, p_id uuid, p_spec jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  i public.incidents;
  v_status public.incident_status;
  v_assignee uuid;
begin
  perform private.require_role(p_org, 'member');
  select * into i from public.incidents where id = p_id and org_id = p_org for update;
  if i.id is null then perform private.fail('NOT_FOUND', 'Incident not found.'); end if;
  v_status := coalesce((p_spec ->> 'status')::public.incident_status, i.status);

  if p_spec ? 'assignee_id' then
    v_assignee := (p_spec ->> 'assignee_id')::uuid;
    if v_assignee is not null and not exists (
      select 1 from public.organization_members where org_id = p_org and user_id = v_assignee) then
      perform private.fail('VALIDATION', 'The assignee must be a member of this organization.');
    end if;
  else
    v_assignee := i.assignee_id;
  end if;

  if v_status <> 'resolved' and i.status = 'resolved' and i.monitor_id is not null and exists (
    select 1 from public.incidents where monitor_id = i.monitor_id and status <> 'resolved' and id <> i.id) then
    perform private.fail('CONFLICT', 'This monitor already has another open incident.');
  end if;

  update public.incidents set
    title = coalesce(p_spec ->> 'title', title),
    severity = coalesce((p_spec ->> 'severity')::public.incident_severity, severity),
    status = v_status,
    resolved_at = case when v_status = 'resolved' then coalesce(resolved_at, now()) else null end,
    assignee_id = v_assignee
  where id = p_id;

  if v_status <> i.status then
    perform private.incident_event(p_id, p_org, case when v_status = 'resolved' then 'resolved' else 'status' end,
                                   'Status changed to ' || v_status::text);
    if v_status = 'resolved' then perform private.enqueue_notifications(p_id, 'incident_resolved'); end if;
  end if;
  if p_spec ? 'severity' and (p_spec ->> 'severity')::public.incident_severity <> i.severity then
    perform private.incident_event(p_id, p_org, 'severity', 'Severity changed to ' || (p_spec ->> 'severity'));
  end if;
  if v_assignee is distinct from i.assignee_id then
    perform private.incident_event(p_id, p_org, 'assigned',
      coalesce((select coalesce(display_name, email::text) from public.profiles where id = v_assignee), 'Unassigned'));
  end if;
  perform private.audit(p_org, 'incident.updated', 'incident', p_id::text, p_spec);
end $$;

create function app.acknowledge_incident(p_org uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_role(p_org, 'member');
  update public.incidents set acknowledged_at = now(), acknowledged_by = auth.uid()
  where id = p_id and org_id = p_org and acknowledged_at is null;
  if not found then
    if not exists (select 1 from public.incidents where id = p_id and org_id = p_org) then
      perform private.fail('NOT_FOUND', 'Incident not found.');
    end if;
    return;
  end if;
  perform private.incident_event(p_id, p_org, 'acknowledged', null);
end $$;

create function app.add_incident_note(p_org uuid, p_id uuid, p_body text, p_public boolean)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  perform private.require_role(p_org, 'member');
  if not exists (select 1 from public.incidents where id = p_id and org_id = p_org) then
    perform private.fail('NOT_FOUND', 'Incident not found.');
  end if;
  insert into public.incident_events (incident_id, org_id, kind, body, public, actor_id)
  values (p_id, p_org, 'note', p_body, coalesce(p_public, false), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create function app.set_postmortem(p_org uuid, p_id uuid, p_body text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_role(p_org, 'member');
  update public.incidents set postmortem = nullif(p_body, '') where id = p_id and org_id = p_org;
  if not found then perform private.fail('NOT_FOUND', 'Incident not found.'); end if;
  perform private.incident_event(p_id, p_org, 'postmortem', 'Postmortem updated');
end $$;

-- ---------------------------------------------------------------------------
-- Notification channels (admin)
-- ---------------------------------------------------------------------------
create function private.new_link_code() returns text language sql volatile as $$
  -- 10 characters from an unambiguous alphabet (~50 bits), valid for 30 minutes.
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + (get_byte(b, i) % 32), 1), '')
  from (select extensions.gen_random_bytes(10) as b) s, generate_series(0, 9) i
$$;

create function app.create_channel(p_org uuid, p_type public.channel_type, p_name text, p_secret_ciphertext text,
                                   p_secret_hint text, p_notify_on text[], p_monitor_ids uuid[])
returns table (id uuid, link_code text)
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_code text;
begin
  perform private.require_role(p_org, 'admin');
  if (select count(*) from public.notification_channels c where c.org_id = p_org) >= 10 then
    perform private.fail('CONFLICT', 'An organization can have at most 10 notification channels.');
  end if;
  if p_monitor_ids is not null and exists (
    select 1 from unnest(p_monitor_ids) mid where not exists (select 1 from public.monitors m where m.id = mid and m.org_id = p_org)) then
    perform private.fail('VALIDATION', 'Unknown monitor in monitor_ids.');
  end if;
  if p_type = 'telegram' then v_code := private.new_link_code(); end if;
  insert into public.notification_channels (org_id, type, name, secret_ciphertext, secret_hint, notify_on, monitor_ids,
                                            link_code_hash, link_expires_at, created_by)
  values (p_org, p_type, p_name, case when p_type = 'discord' then p_secret_ciphertext end,
          case when p_type = 'discord' then p_secret_hint end,
          coalesce(p_notify_on, array['incident_opened', 'incident_resolved']), p_monitor_ids,
          case when v_code is not null then extensions.digest(v_code, 'sha256') end,
          case when v_code is not null then now() + interval '30 minutes' end, auth.uid())
  returning notification_channels.id into v_id;
  perform private.audit(p_org, 'channel.created', 'channel', v_id::text, jsonb_build_object('type', p_type, 'name', p_name));
  return query select v_id, v_code;
end $$;

-- p_spec: name, enabled, notify_on, monitor_ids (null = all), secret_ciphertext + secret_hint (Discord URL change)
create function app.update_channel(p_org uuid, p_id uuid, p_spec jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.notification_channels; v_monitors uuid[];
begin
  perform private.require_role(p_org, 'admin');
  select * into c from public.notification_channels where id = p_id and org_id = p_org for update;
  if c.id is null then perform private.fail('NOT_FOUND', 'Channel not found.'); end if;
  if p_spec ? 'monitor_ids' then
    v_monitors := case when jsonb_typeof(p_spec -> 'monitor_ids') = 'array'
                       then array(select jsonb_array_elements_text(p_spec -> 'monitor_ids')::uuid) end;
    if v_monitors is not null and exists (
      select 1 from unnest(v_monitors) mid where not exists (select 1 from public.monitors m where m.id = mid and m.org_id = p_org)) then
      perform private.fail('VALIDATION', 'Unknown monitor in monitor_ids.');
    end if;
  else
    v_monitors := c.monitor_ids;
  end if;
  update public.notification_channels set
    name = coalesce(p_spec ->> 'name', name),
    enabled = coalesce((p_spec ->> 'enabled')::boolean, enabled),
    disabled_reason = case when (p_spec ->> 'enabled')::boolean then null else disabled_reason end,
    notify_on = coalesce(array(select jsonb_array_elements_text(p_spec -> 'notify_on')), notify_on),
    monitor_ids = v_monitors,
    secret_ciphertext = case when type = 'discord' and p_spec ? 'secret_ciphertext' then p_spec ->> 'secret_ciphertext' else secret_ciphertext end,
    secret_hint = case when type = 'discord' and p_spec ? 'secret_hint' then p_spec ->> 'secret_hint' else secret_hint end
  where id = p_id;
  perform private.audit(p_org, 'channel.updated', 'channel', p_id::text, p_spec - 'secret_ciphertext');
end $$;

create function app.delete_channel(p_org uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_role(p_org, 'admin');
  delete from public.notification_channels where id = p_id and org_id = p_org;
  if not found then perform private.fail('NOT_FOUND', 'Channel not found.'); end if;
  perform private.audit(p_org, 'channel.deleted', 'channel', p_id::text);
end $$;

create function app.new_telegram_link_code(p_org uuid, p_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare v_code text := private.new_link_code();
begin
  perform private.require_role(p_org, 'admin');
  update public.notification_channels
  set link_code_hash = extensions.digest(v_code, 'sha256'), link_expires_at = now() + interval '30 minutes'
  where id = p_id and org_id = p_org and type = 'telegram';
  if not found then perform private.fail('NOT_FOUND', 'Telegram channel not found.'); end if;
  return v_code;
end $$;

-- Called by the API's Telegram webhook (after it checked Telegram's secret header). Runs as anon.
create function app.link_telegram_chat(p_code text, p_chat_id bigint, p_chat_title text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_org uuid; v_name text;
begin
  update public.notification_channels
  set telegram_chat_id = p_chat_id, telegram_chat_title = left(p_chat_title, 128),
      link_code_hash = null, link_expires_at = null, enabled = true, disabled_reason = null
  where link_code_hash = extensions.digest(upper(p_code), 'sha256') and link_expires_at > now() and type = 'telegram'
  returning id, org_id, name into v_id, v_org, v_name;
  if v_id is null then return null; end if;
  insert into public.audit_logs (org_id, actor_user_id, action, target_type, target_id, metadata)
  values (v_org, null, 'channel.telegram_linked', 'channel', v_id::text, jsonb_build_object('chat_title', left(p_chat_title, 128)));
  return v_name;
end $$;

create function app.send_test_notification(p_org uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.notification_channels; v_org_name text;
begin
  perform private.require_role(p_org, 'admin');
  select * into c from public.notification_channels where id = p_id and org_id = p_org;
  if c.id is null then perform private.fail('NOT_FOUND', 'Channel not found.'); end if;
  if c.type = 'telegram' and c.telegram_chat_id is null then
    perform private.fail('CONFLICT', 'Link a Telegram chat first.');
  end if;
  select name into v_org_name from public.organizations where id = p_org;
  insert into public.notification_deliveries (org_id, channel_id, event, dedupe_key, payload)
  values (p_org, p_id, 'test', p_id || ':test:' || floor(extract(epoch from now()) / 60)::bigint,
          jsonb_build_object('event', 'test', 'org_name', v_org_name, 'org_id', p_org))
  on conflict (dedupe_key) do nothing;
  if not found then perform private.fail('RATE_LIMITED', 'One test message per minute.'); end if;
end $$;

-- ---------------------------------------------------------------------------
-- Worker: deliveries and maintenance
-- ---------------------------------------------------------------------------
create function worker.claim_deliveries(p_limit int)
returns table (id bigint, channel_type public.channel_type, secret_ciphertext text, telegram_chat_id bigint,
               payload jsonb, attempts smallint)
language plpgsql security definer set search_path = '' as $$
begin
  if not private.setting_bool('notifications_enabled', true) then return; end if;
  return query
  with due as (
    select d.id from public.notification_deliveries d
    join public.notification_channels c on c.id = d.channel_id
    where c.enabled and d.next_attempt_at <= now()
      and (d.status = 'pending' or (d.status = 'sending' and d.lease_expires_at < now()))
    order by d.next_attempt_at
    limit least(greatest(p_limit, 0), 10)
    for update of d skip locked
  ), claimed as (
    update public.notification_deliveries d
    set status = 'sending', lease_expires_at = now() + interval '2 minutes', attempts = d.attempts + 1
    from due where d.id = due.id
    returning d.*
  )
  select cl.id, c.type, c.secret_ciphertext, c.telegram_chat_id, cl.payload, cl.attempts
  from claimed cl join public.notification_channels c on c.id = cl.channel_id;
end $$;

-- p_results: [{id, ok, error, retry_after_s, disable_channel}]
create function worker.complete_deliveries(p_results jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare r jsonb; d public.notification_deliveries; v_done int := 0; v_delay interval;
begin
  for r in select * from jsonb_array_elements(p_results) loop
    select * into d from public.notification_deliveries where id = (r ->> 'id')::bigint and status = 'sending' for update;
    continue when d.id is null;
    if (r ->> 'ok')::boolean then
      update public.notification_deliveries set status = 'sent', sent_at = now(), last_error = null, lease_expires_at = null where id = d.id;
    else
      if coalesce((r ->> 'disable_channel')::boolean, false) then
        update public.notification_channels set enabled = false, disabled_reason = left(r ->> 'error', 300) where id = d.channel_id;
        update public.notification_deliveries set status = 'failed', last_error = left(r ->> 'error', 300), lease_expires_at = null where id = d.id;
      elsif d.attempts >= 5 then
        update public.notification_deliveries set status = 'failed', last_error = left(r ->> 'error', 300), lease_expires_at = null where id = d.id;
      else
        -- Backoff 1, 5, 15, 60 minutes, or the provider's retry_after if that is longer.
        v_delay := greatest(
          make_interval(mins => (array[1, 5, 15, 60])[least(d.attempts, 4)]),
          make_interval(secs => coalesce((r ->> 'retry_after_s')::numeric, 0)::double precision));
        update public.notification_deliveries set status = 'pending', next_attempt_at = now() + v_delay,
          last_error = left(r ->> 'error', 300), lease_expires_at = null where id = d.id;
      end if;
    end if;
    v_done := v_done + 1;
  end loop;
  return v_done;
end $$;

-- Rolls up the given hour range (re-runnable: upsert).
create function worker.rollup_hours(p_from timestamptz, p_to timestamptz)
returns int language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  insert into public.monitor_rollups_hourly (monitor_id, hour, checks, failures, ok_count, sum_ms, max_ms)
  select monitor_id, date_trunc('hour', scheduled_for), count(*)::int, (count(*) filter (where not ok))::int,
         (count(*) filter (where ok))::int, coalesce(sum(response_ms) filter (where ok), 0), max(response_ms) filter (where ok)
  from public.check_results
  where scheduled_for >= date_trunc('hour', p_from) and scheduled_for < date_trunc('hour', p_to)
  group by 1, 2
  on conflict (monitor_id, hour) do update set
    checks = excluded.checks, failures = excluded.failures, ok_count = excluded.ok_count,
    sum_ms = excluded.sum_ms, max_ms = excluded.max_ms;
  get diagnostics v = row_count;
  return v;
end $$;

create function private.delete_batch(p_sql text) returns int language plpgsql as $$
declare v int;
begin
  execute p_sql;
  get diagnostics v = row_count;
  return v;
end $$;

-- Hourly: rollups for the last 3 complete hours, retention in batches of 5,000, degraded-mode check,
-- one quota snapshot per day. Returns what it did.
create function worker.run_maintenance()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_db_bytes bigint := pg_database_size(current_database());
  v_degraded boolean := v_db_bytes > private.setting_int('degraded_db_bytes', 400000000);
  v_raw_days int := case when v_degraded then private.setting_int('degraded_raw_retention_days', 3)
                         else private.setting_int('raw_retention_days', 7) end;
  v_out jsonb;
begin
  update private.system_settings set value = to_jsonb(v_degraded), updated_at = now()
  where key = 'degraded_mode' and value <> to_jsonb(v_degraded);

  v_out := jsonb_build_object(
    'rollup_rows', worker.rollup_hours(date_trunc('hour', now()) - interval '3 hours', date_trunc('hour', now())),
    'deleted_results', private.delete_batch(format(
      'delete from public.check_results where ctid in (select ctid from public.check_results where scheduled_for < now() - interval %L limit 5000)',
      v_raw_days || ' days')),
    'deleted_rollups', private.delete_batch(format(
      'delete from public.monitor_rollups_hourly where ctid in (select ctid from public.monitor_rollups_hourly where hour < now() - interval %L limit 5000)',
      private.setting_int('rollup_retention_days', 30) || ' days')),
    'deleted_runs', private.delete_batch(
      'delete from public.worker_runs where ctid in (select ctid from public.worker_runs where started_at < now() - interval ''7 days'' limit 5000)'),
    'deleted_deliveries', private.delete_batch(
      'delete from public.notification_deliveries where ctid in (select ctid from public.notification_deliveries where created_at < now() - interval ''30 days'' and status in (''sent'', ''failed'') limit 5000)'),
    'deleted_audit', private.delete_batch(
      'delete from public.audit_logs where ctid in (select ctid from public.audit_logs where created_at < now() - interval ''90 days'' limit 5000)'),
    'db_bytes', v_db_bytes,
    'degraded', v_degraded);

  insert into private.quota_snapshots (day, metrics)
  values (current_date, v_out || jsonb_build_object(
    'monitors_active', (select count(*) from public.monitors where not paused),
    'checks_today', (select count(*) from public.check_results where scheduled_for >= current_date),
    'runs_today', (select count(*) from public.worker_runs where started_at >= current_date),
    'max_subrequests_today', (select max(subrequests) from public.worker_runs where started_at >= current_date),
    'deliveries_today', (select count(*) from public.notification_deliveries where created_at >= current_date),
    'users', (select count(*) from auth.users)))
  on conflict (day) do update set metrics = excluded.metrics, taken_at = now();
  return v_out;
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'app.create_incident(uuid, text, public.incident_severity, uuid, text)',
    'app.update_incident(uuid, uuid, jsonb)',
    'app.acknowledge_incident(uuid, uuid)',
    'app.add_incident_note(uuid, uuid, text, boolean)',
    'app.set_postmortem(uuid, uuid, text)',
    'app.create_channel(uuid, public.channel_type, text, text, text, text[], uuid[])',
    'app.update_channel(uuid, uuid, jsonb)',
    'app.delete_channel(uuid, uuid)',
    'app.new_telegram_link_code(uuid, uuid)',
    'app.send_test_notification(uuid, uuid)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

revoke all on function app.link_telegram_chat(text, bigint, text) from public;
grant execute on function app.link_telegram_chat(text, bigint, text) to anon;

revoke all on function worker.claim_deliveries(int), worker.complete_deliveries(jsonb), worker.rollup_hours(timestamptz, timestamptz),
  worker.run_maintenance() from public;
grant execute on function worker.claim_deliveries(int), worker.complete_deliveries(jsonb), worker.rollup_hours(timestamptz, timestamptz),
  worker.run_maintenance() to cloudpulse_worker;
revoke all on function private.delete_batch(text) from public;
revoke all on function private.new_link_code() from public;

-- Degraded mode (database ≥ 80 % of the Free quota) refuses new or resumed monitors.
create or replace function private.check_active_capacity(p_org uuid, p_exclude uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if private.setting_bool('degraded_mode', false) then
    perform private.fail('GLOBAL_CAPACITY', 'CloudPulse is near its free storage limit and is not accepting new monitors right now.');
  end if;
  if (select count(*) from public.monitors where org_id = p_org and id is distinct from p_exclude)
     >= private.plan_limit(p_org, 'monitors', 5) then
    perform private.fail('LIMIT_MONITORS', format('Your plan allows %s monitors.', private.plan_limit(p_org, 'monitors', 5)));
  end if;
  if (select count(*) from public.monitors where not paused and id is distinct from p_exclude)
     >= private.setting_int('max_active_monitors', 50) then
    perform private.fail('GLOBAL_CAPACITY', 'The beta is at monitoring capacity. Try again later.');
  end if;
end $$;
