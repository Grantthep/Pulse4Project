-- CloudPulse Phase 2: verified domains, monitors, check results and the job lease scheduler.
-- See docs/ARCHITECTURE.md §4 (job lifecycle) and docs/SECURITY.md §3 (why domains must be verified).

create schema if not exists worker;
revoke all on schema worker from public;

create type public.domain_method as enum ('dns_txt', 'http_file');
create type public.domain_status as enum ('pending', 'verified', 'failed');
create type public.monitor_type as enum ('http', 'keyword', 'heartbeat');
create type public.http_method as enum ('GET', 'HEAD');
create type public.monitor_state as enum ('pending', 'up', 'degraded', 'down', 'paused');
create type public.keyword_mode as enum ('present', 'absent');

insert into private.system_settings (key, value) values
  ('max_active_monitors', '50'),
  ('monitoring_enabled', 'true')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Verified domains
-- ---------------------------------------------------------------------------
create table public.verified_domains (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  -- For dns_txt this is a registrable domain or subdomain and covers its subdomains.
  -- For http_file it is one exact host.
  domain extensions.citext not null
    check (domain::text ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$' and char_length(domain::text) <= 253),
  method public.domain_method not null,
  token text not null check (token ~ '^cp-verify=[0-9a-f]{32}$'),
  status public.domain_status not null default 'pending',
  verified_at timestamptz,
  last_checked_at timestamptz,
  last_error text check (char_length(last_error) <= 300),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (org_id, domain)
);

-- ---------------------------------------------------------------------------
-- Monitors (the schedule and lease live on the row; a "job" is (monitor_id, scheduled_for))
-- ---------------------------------------------------------------------------
create table public.monitors (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  domain_id uuid references public.verified_domains (id) on delete restrict,
  name text not null check (char_length(name) between 1 and 80),
  type public.monitor_type not null,
  url text check (char_length(url) <= 2048),
  host extensions.citext,
  method public.http_method not null default 'GET',
  expected_status_min smallint not null default 200 check (expected_status_min between 100 and 599),
  expected_status_max smallint not null default 399 check (expected_status_max between 100 and 599),
  keyword text check (char_length(keyword) between 1 and 128),
  keyword_mode public.keyword_mode,
  interval_s integer not null default 300 check (interval_s between 300 and 86400),
  timeout_ms integer not null default 10000 check (timeout_ms between 1000 and 10000),
  failure_threshold smallint not null default 2 check (failure_threshold between 1 and 10),
  recovery_threshold smallint not null default 2 check (recovery_threshold between 1 and 10),
  latency_threshold_ms integer check (latency_threshold_ms between 100 and 60000),
  paused boolean not null default false,
  state public.monitor_state not null default 'pending',
  state_changed_at timestamptz not null default now(),
  consecutive_failures smallint not null default 0,
  consecutive_successes smallint not null default 0,
  internal_error_streak smallint not null default 0,
  needs_attention boolean not null default false,
  last_checked_at timestamptz,
  last_status_code smallint,
  last_response_ms integer,
  last_error_category smallint,
  next_run_at timestamptz not null default now(),
  lease_token uuid,
  lease_owner text,
  lease_expires_at timestamptz,
  shard smallint not null default 0 check (shard between 0 and 3),
  heartbeat_token_hash bytea unique,
  last_heartbeat_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, name),
  check (expected_status_min <= expected_status_max),
  check ((keyword is null) = (keyword_mode is null)),
  check ((type = 'keyword') = (keyword is not null)),
  check (
    (type = 'heartbeat' and url is null and host is null and domain_id is null and heartbeat_token_hash is not null)
    or (type <> 'heartbeat' and url is not null and host is not null and domain_id is not null and heartbeat_token_hash is null)
  )
);
create index monitors_due_idx on public.monitors (shard, next_run_at) where not paused;
create index monitors_org_idx on public.monitors (org_id, created_at desc);
create index monitors_domain_idx on public.monitors (domain_id);

create trigger monitors_touch before update on public.monitors
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Check results (raw, 7-day retention in Phase 3). PK is the idempotency key.
-- error_category: 0 none, 1 timeout, 2 dns, 3 tls, 4 connect, 5 http_status, 6 keyword,
-- 7 redirect_policy, 8 redirect_budget, 9 body_too_large, 10 internal, 11 heartbeat_missed,
-- 12 url_policy, 13 domain_unverified
-- ---------------------------------------------------------------------------
create table public.check_results (
  monitor_id uuid not null references public.monitors (id) on delete cascade,
  scheduled_for timestamptz not null,
  checked_at timestamptz not null,
  ok boolean not null,
  degraded boolean not null default false,
  status_code smallint,
  response_ms integer,
  error_category smallint not null default 0 check (error_category between 0 and 13),
  colo text check (char_length(colo) <= 8),
  primary key (monitor_id, scheduled_for)
);

-- One row per dispatcher invocation: engine observability (docs/ARCHITECTURE.md §4.4).
create table public.worker_runs (
  id bigint generated always as identity primary key,
  worker text not null,
  cron text,
  shard smallint not null default 0,
  started_at timestamptz not null,
  finished_at timestamptz not null,
  claimed integer not null default 0,
  completed integer not null default 0,
  subrequests integer not null default 0,
  errors integer not null default 0,
  notes jsonb not null default '{}'::jsonb
);
create index worker_runs_started_idx on public.worker_runs (started_at desc);

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['verified_domains', 'monitors', 'check_results', 'worker_runs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

grant select on public.verified_domains, public.monitors, public.check_results to authenticated;
-- Lease, token-hash and scheduling internals are not readable by users.
revoke select on public.monitors from authenticated;
grant select (id, org_id, domain_id, name, type, url, host, method, expected_status_min, expected_status_max,
              keyword, keyword_mode, interval_s, timeout_ms, failure_threshold, recovery_threshold,
              latency_threshold_ms, paused, state, state_changed_at, consecutive_failures, consecutive_successes,
              needs_attention, last_checked_at, last_status_code, last_response_ms, last_error_category,
              next_run_at, last_heartbeat_at, created_by, created_at, updated_at)
  on public.monitors to authenticated;

create policy domains_read on public.verified_domains for select to authenticated
  using (private.has_org_role(org_id, 'viewer'));
create policy monitors_read on public.monitors for select to authenticated
  using (private.has_org_role(org_id, 'viewer'));
create policy results_read on public.check_results for select to authenticated
  using (exists (select 1 from public.monitors m where m.id = monitor_id and private.has_org_role(m.org_id, 'viewer')));
-- worker_runs: no policies, so no user can read it.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function private.setting_bool(p_key text, p_default boolean)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select (value #>> '{}')::boolean from private.system_settings where key = p_key), p_default)
$$;
revoke all on function private.setting_bool(text, boolean) from public;

create function private.plan_limit(p_org uuid, p_key text, p_default int)
returns int language sql stable security definer set search_path = '' as $$
  select coalesce((select (p.limits ->> p_key)::int from public.subscriptions s
                   join public.plans p on p.id = s.plan_id where s.org_id = p_org), p_default)
$$;
revoke all on function private.plan_limit(uuid, text, int) from public;

-- Does a verified domain row authorize checks against this host?
create function private.domain_covers(p_domain public.verified_domains, p_host text)
returns boolean language sql immutable as $$
  select p_domain.status = 'verified' and (
    lower(p_host) = p_domain.domain::text
    or (p_domain.method = 'dns_txt' and lower(p_host) like '%.' || p_domain.domain::text)
  )
$$;

create function private.new_secret(p_prefix text) returns text
language sql volatile as $$
  select p_prefix || rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=')
$$;

-- ---------------------------------------------------------------------------
-- Domains (admin)
-- ---------------------------------------------------------------------------
create function app.create_domain(p_org uuid, p_domain text, p_method public.domain_method)
returns table (id uuid, token text)
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_token text := 'cp-verify=' || encode(extensions.gen_random_bytes(16), 'hex');
begin
  perform private.require_role(p_org, 'admin');
  if (select count(*) from public.verified_domains d where d.org_id = p_org) >= 10 then
    perform private.fail('CONFLICT', 'An organization can register at most 10 domains.');
  end if;
  insert into public.verified_domains (org_id, domain, method, token, created_by)
  values (p_org, lower(p_domain), p_method, v_token, auth.uid())
  returning verified_domains.id into v_id;
  perform private.audit(p_org, 'domain.created', 'domain', v_id::text,
                        jsonb_build_object('domain', lower(p_domain), 'method', p_method));
  return query select v_id, v_token;
end $$;

-- Called by the API after it performed the DNS or HTTP verification check itself.
create function app.record_domain_check(p_org uuid, p_id uuid, p_ok boolean, p_error text)
returns public.domain_status
language plpgsql security definer set search_path = '' as $$
declare v_prev public.domain_status; v_new public.domain_status;
begin
  perform private.require_role(p_org, 'admin');
  select status into v_prev from public.verified_domains where id = p_id and org_id = p_org for update;
  if v_prev is null then perform private.fail('NOT_FOUND', 'Domain not found.'); end if;
  v_new := case when p_ok then 'verified' when v_prev = 'verified' then 'verified' else 'failed' end;
  -- A manual re-check that fails does not revoke a verified domain; the daily re-verification does (Phase 3).
  update public.verified_domains
  set status = v_new,
      verified_at = case when p_ok then now() else verified_at end,
      last_checked_at = now(),
      last_error = case when p_ok then null else left(p_error, 300) end
  where id = p_id;
  if p_ok and v_prev <> 'verified' then
    perform private.audit(p_org, 'domain.verified', 'domain', p_id::text);
  end if;
  return v_new;
end $$;

create function app.delete_domain(p_org uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_domain text;
begin
  perform private.require_role(p_org, 'admin');
  if exists (select 1 from public.monitors where domain_id = p_id) then
    perform private.fail('CONFLICT', 'Delete the monitors that use this domain first.');
  end if;
  delete from public.verified_domains where id = p_id and org_id = p_org returning domain::text into v_domain;
  if v_domain is null then perform private.fail('NOT_FOUND', 'Domain not found.'); end if;
  perform private.audit(p_org, 'domain.deleted', 'domain', p_id::text, jsonb_build_object('domain', v_domain));
end $$;

-- ---------------------------------------------------------------------------
-- Monitors (member to create/update/pause, admin to delete)
-- p_spec keys: name, type, url, host, method, expected_status_min, expected_status_max, keyword,
--              keyword_mode, interval_s, timeout_ms, failure_threshold, recovery_threshold, latency_threshold_ms
-- The API validates URLs with the SSRF policy first; the database re-checks domain coverage and limits.
-- ---------------------------------------------------------------------------
create function private.check_monitor_target(p_org uuid, p_type public.monitor_type, p_host text)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v_domain public.verified_domains;
begin
  if p_type = 'heartbeat' then return null; end if;
  if p_host is null then perform private.fail('VALIDATION', 'A URL is required.'); end if;
  select d.* into v_domain from public.verified_domains d
  where d.org_id = p_org and private.domain_covers(d, p_host)
  order by char_length(d.domain::text) desc limit 1;
  if v_domain.id is null then
    perform private.fail('DOMAIN_NOT_VERIFIED', format('Verify ownership of %s (or a parent domain) before monitoring it.', p_host));
  end if;
  return v_domain.id;
end $$;

create function private.check_active_capacity(p_org uuid, p_exclude uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if (select count(*) from public.monitors where org_id = p_org and id is distinct from p_exclude)
     >= private.plan_limit(p_org, 'monitors', 5) then
    perform private.fail('LIMIT_MONITORS', format('Your plan allows %s monitors.', private.plan_limit(p_org, 'monitors', 5)));
  end if;
  if (select count(*) from public.monitors where not paused and id is distinct from p_exclude)
     >= private.setting_int('max_active_monitors', 50) then
    perform private.fail('GLOBAL_CAPACITY', 'The beta is at monitoring capacity. Try again later.');
  end if;
end $$;

create function app.create_monitor(p_org uuid, p_spec jsonb)
returns table (id uuid, heartbeat_token text)
language plpgsql security definer set search_path = '' as $$
declare
  v_type public.monitor_type := (p_spec ->> 'type')::public.monitor_type;
  v_interval int := coalesce((p_spec ->> 'interval_s')::int, 300);
  v_domain uuid;
  v_token text;
  v_id uuid;
begin
  perform private.require_role(p_org, 'member');
  perform private.check_active_capacity(p_org, null);
  if v_interval < private.plan_limit(p_org, 'min_interval_s', 300) then
    perform private.fail('VALIDATION', format('The minimum interval on your plan is %s seconds.', private.plan_limit(p_org, 'min_interval_s', 300)));
  end if;
  v_domain := private.check_monitor_target(p_org, v_type, p_spec ->> 'host');
  if v_type = 'heartbeat' then v_token := private.new_secret('cph_'); end if;

  insert into public.monitors (
    org_id, domain_id, name, type, url, host, method, expected_status_min, expected_status_max,
    keyword, keyword_mode, interval_s, timeout_ms, failure_threshold, recovery_threshold,
    latency_threshold_ms, heartbeat_token_hash, next_run_at, created_by)
  values (
    p_org, v_domain, p_spec ->> 'name', v_type,
    case when v_type = 'heartbeat' then null else p_spec ->> 'url' end,
    case when v_type = 'heartbeat' then null else lower(p_spec ->> 'host') end,
    coalesce((p_spec ->> 'method')::public.http_method, 'GET'),
    coalesce((p_spec ->> 'expected_status_min')::smallint, 200),
    coalesce((p_spec ->> 'expected_status_max')::smallint, 399),
    case when v_type = 'keyword' then p_spec ->> 'keyword' end,
    case when v_type = 'keyword' then coalesce((p_spec ->> 'keyword_mode')::public.keyword_mode, 'present') end,
    v_interval,
    coalesce((p_spec ->> 'timeout_ms')::int, 10000),
    coalesce((p_spec ->> 'failure_threshold')::smallint, 2),
    coalesce((p_spec ->> 'recovery_threshold')::smallint, 2),
    (p_spec ->> 'latency_threshold_ms')::int,
    case when v_token is null then null else extensions.digest(v_token, 'sha256') end,
    -- HTTP checks start right away; a heartbeat gets one full interval to send its first ping.
    case when v_type = 'heartbeat' then now() + make_interval(secs => v_interval) else now() end,
    auth.uid())
  returning monitors.id into v_id;

  perform private.audit(p_org, 'monitor.created', 'monitor', v_id::text,
                        jsonb_build_object('name', p_spec ->> 'name', 'type', v_type, 'host', p_spec ->> 'host'));
  return query select v_id, v_token;
end $$;

create function app.update_monitor(p_org uuid, p_id uuid, p_spec jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_m public.monitors; v_domain uuid; v_interval int;
begin
  perform private.require_role(p_org, 'member');
  select * into v_m from public.monitors where id = p_id and org_id = p_org for update;
  if v_m.id is null then perform private.fail('NOT_FOUND', 'Monitor not found.'); end if;
  v_interval := coalesce((p_spec ->> 'interval_s')::int, v_m.interval_s);
  if v_interval < private.plan_limit(p_org, 'min_interval_s', 300) then
    perform private.fail('VALIDATION', 'Interval is below your plan minimum.');
  end if;
  if v_m.type <> 'heartbeat' and p_spec ? 'host' then
    v_domain := private.check_monitor_target(p_org, v_m.type, p_spec ->> 'host');
  else
    v_domain := v_m.domain_id;
  end if;
  update public.monitors set
    name = coalesce(p_spec ->> 'name', name),
    url = case when type = 'heartbeat' then null else coalesce(p_spec ->> 'url', url) end,
    host = case when type = 'heartbeat' then null else coalesce(lower(p_spec ->> 'host'), host) end,
    domain_id = v_domain,
    method = coalesce((p_spec ->> 'method')::public.http_method, method),
    expected_status_min = coalesce((p_spec ->> 'expected_status_min')::smallint, expected_status_min),
    expected_status_max = coalesce((p_spec ->> 'expected_status_max')::smallint, expected_status_max),
    keyword = case when type = 'keyword' then coalesce(p_spec ->> 'keyword', keyword) end,
    keyword_mode = case when type = 'keyword' then coalesce((p_spec ->> 'keyword_mode')::public.keyword_mode, keyword_mode) end,
    interval_s = v_interval,
    timeout_ms = coalesce((p_spec ->> 'timeout_ms')::int, timeout_ms),
    failure_threshold = coalesce((p_spec ->> 'failure_threshold')::smallint, failure_threshold),
    recovery_threshold = coalesce((p_spec ->> 'recovery_threshold')::smallint, recovery_threshold),
    latency_threshold_ms = case when p_spec ? 'latency_threshold_ms' then (p_spec ->> 'latency_threshold_ms')::int else latency_threshold_ms end
  where id = p_id;
  perform private.audit(p_org, 'monitor.updated', 'monitor', p_id::text, p_spec - 'url');
end $$;

create function app.set_monitor_paused(p_org uuid, p_id uuid, p_paused boolean)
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
  perform private.audit(p_org, case when p_paused then 'monitor.paused' else 'monitor.resumed' end, 'monitor', p_id::text);
end $$;

create function app.delete_monitor(p_org uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  perform private.require_role(p_org, 'admin');
  delete from public.monitors where id = p_id and org_id = p_org returning name into v_name;
  if v_name is null then perform private.fail('NOT_FOUND', 'Monitor not found.'); end if;
  perform private.audit(p_org, 'monitor.deleted', 'monitor', p_id::text, jsonb_build_object('name', v_name));
end $$;

create function app.rotate_heartbeat_token(p_org uuid, p_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare v_token text := private.new_secret('cph_');
begin
  perform private.require_role(p_org, 'member');
  update public.monitors set heartbeat_token_hash = extensions.digest(v_token, 'sha256')
  where id = p_id and org_id = p_org and type = 'heartbeat';
  if not found then perform private.fail('NOT_FOUND', 'Heartbeat monitor not found.'); end if;
  perform private.audit(p_org, 'monitor.heartbeat_token_rotated', 'monitor', p_id::text);
  return v_token;
end $$;

-- Public heartbeat ping. Counts at most one ping per 4 minutes per monitor.
create function app.record_heartbeat(p_token text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_last timestamptz;
begin
  select id, last_heartbeat_at into v_id, v_last from public.monitors
  where heartbeat_token_hash = extensions.digest(p_token, 'sha256') and type = 'heartbeat' and not paused
  for update;
  if v_id is null then return 'not_found'; end if;
  if v_last is not null and v_last > now() - interval '4 minutes' then return 'rate_limited'; end if;
  update public.monitors set last_heartbeat_at = now() where id = v_id;
  return 'ok';
end $$;

-- ---------------------------------------------------------------------------
-- Worker functions (role cloudpulse_worker only)
-- ---------------------------------------------------------------------------
create function worker.claim_due_checks(p_limit int, p_shard int, p_runner text, p_lease_seconds int default 90)
returns table (
  monitor_id uuid, lease_token uuid, scheduled_for timestamptz, type public.monitor_type, url text, host text,
  method public.http_method, expected_status_min smallint, expected_status_max smallint, keyword text,
  keyword_mode public.keyword_mode, timeout_ms int, latency_threshold_ms int, interval_s int,
  last_heartbeat_at timestamptz, domain_verified boolean, domain text, domain_method public.domain_method)
language plpgsql security definer set search_path = '' as $$
begin
  if not private.setting_bool('monitoring_enabled', true) then return; end if;
  return query
  with due as (
    select m.id from public.monitors m
    where not m.paused and m.shard = p_shard and m.next_run_at <= now()
      and (m.lease_expires_at is null or m.lease_expires_at < now())
    order by m.next_run_at
    limit least(greatest(p_limit, 0), 50)
    for update skip locked
  ), leased as (
    update public.monitors m
    set lease_token = gen_random_uuid(),
        lease_owner = left(p_runner, 64),
        lease_expires_at = now() + make_interval(secs => p_lease_seconds)
    from due where m.id = due.id
    returning m.*
  )
  select l.id, l.lease_token, l.next_run_at, l.type, l.url, l.host::text, l.method, l.expected_status_min,
         l.expected_status_max, l.keyword, l.keyword_mode, l.timeout_ms, l.latency_threshold_ms, l.interval_s,
         l.last_heartbeat_at,
         coalesce(d.status = 'verified' and private.domain_covers(d, l.host::text), l.type = 'heartbeat'),
         d.domain::text, d.method
  from leased l
  left join public.verified_domains d on d.id = l.domain_id;
end $$;

-- Records a batch of results. Items whose lease_token no longer matches (lease expired and the
-- monitor was re-claimed, or it was paused/edited) are ignored: the lease token is a fencing token.
create function worker.complete_checks(p_results jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  m public.monitors;
  v_ok boolean;
  v_degraded boolean;
  v_cat smallint;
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

    insert into public.check_results (monitor_id, scheduled_for, checked_at, ok, degraded, status_code, response_ms, error_category, colo)
    values (m.id, m.next_run_at, coalesce((r ->> 'checked_at')::timestamptz, now()), v_ok, v_degraded,
            (r ->> 'status_code')::smallint, (r ->> 'response_ms')::int, v_cat, left(r ->> 'colo', 8))
    on conflict (monitor_id, scheduled_for) do nothing;
    get diagnostics v_inserted = row_count;

    if v_inserted = 1 then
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
        internal_error_streak = case when v_cat = 10 then internal_error_streak + 1 else 0 end,
        needs_attention = (case when v_cat = 10 then internal_error_streak + 1 else 0 end) >= 5,
        last_checked_at = coalesce((r ->> 'checked_at')::timestamptz, now()),
        last_status_code = (r ->> 'status_code')::smallint,
        last_response_ms = (r ->> 'response_ms')::int,
        last_error_category = v_cat
      where id = m.id;
    end if;

    -- Advance the schedule without bursting after an outage of the dispatcher.
    update public.monitors set
      next_run_at = greatest(m.next_run_at + make_interval(secs => m.interval_s), now()),
      lease_token = null, lease_owner = null, lease_expires_at = null
    where id = m.id;
    v_done := v_done + 1;
  end loop;
  return v_done;
end $$;

create function worker.record_run(p_run jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.worker_runs (worker, cron, shard, started_at, finished_at, claimed, completed, subrequests, errors, notes)
  values (left(p_run ->> 'worker', 64), left(p_run ->> 'cron', 64), coalesce((p_run ->> 'shard')::smallint, 0),
          (p_run ->> 'started_at')::timestamptz, (p_run ->> 'finished_at')::timestamptz,
          coalesce((p_run ->> 'claimed')::int, 0), coalesce((p_run ->> 'completed')::int, 0),
          coalesce((p_run ->> 'subrequests')::int, 0), coalesce((p_run ->> 'errors')::int, 0),
          coalesce(p_run -> 'notes', '{}'::jsonb));
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'app' loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'worker' loop
    execute format('revoke all on function %s from public', f);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'private' and p.proname in ('check_monitor_target', 'check_active_capacity', 'new_secret', 'domain_covers') loop
    execute format('revoke all on function %s from public', f);
  end loop;
end $$;

grant usage on schema app to anon;
grant execute on function app.record_heartbeat(text) to anon;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cloudpulse_worker') then
    create role cloudpulse_worker nologin noinherit;
  end if;
end $$;
grant usage on schema worker to cloudpulse_worker;
grant execute on all functions in schema worker to cloudpulse_worker;
-- The API role also serves unauthenticated heartbeat pings as `anon`.
grant anon to cloudpulse_api;
