-- Phase 5: public status pages, maintenance windows, org API keys, usage and entitlements.

-- ---------------------------------------------------------------------------
-- Entitlements helper
-- ---------------------------------------------------------------------------
create function private.plan_feature(p_org uuid, p_feature text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select (p.features ->> p_feature)::boolean from public.subscriptions s
                   join public.plans p on p.id = s.plan_id where s.org_id = p_org), false)
$$;
revoke all on function private.plan_feature(uuid, text) from public;

-- Org API keys count against this limit (not in the plan rows from Phase 1, so add it).
update public.plans set limits = limits || '{"api_keys": 3}' where id = 'beta';
update public.plans set limits = limits || '{"api_keys": 0}' where id <> 'beta';


-- Requests made with an org API key carry a `cp_max_role` claim (set by the API, never by a
-- client: Supabase JWTs cannot contain it unless signed by the project). The database caps the
-- caller's role with it, so a key can never act above its scope even if an API check is missed.
create or replace function private.require_role(p_org uuid, p_min public.member_role) returns public.member_role
language plpgsql stable security definer set search_path = '' as $$
declare v_role public.member_role; v_cap text;
begin
  select role into v_role from public.organization_members
  where org_id = p_org and user_id = auth.uid();
  if v_role is null then
    perform private.fail('NOT_FOUND', 'Organization not found.');
  end if;
  v_cap := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'cp_max_role';
  if v_cap is not null then
    v_role := least(v_role, v_cap::public.member_role);
  end if;
  if v_role < p_min then
    perform private.fail('FORBIDDEN', format('Requires the %s role.', p_min));
  end if;
  return v_role;
end $$;

-- ---------------------------------------------------------------------------
-- Status pages
-- ---------------------------------------------------------------------------
create table public.status_pages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  slug extensions.citext not null unique
    check (slug::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug::text) between 3 and 40),
  title text not null check (char_length(title) between 1 and 80),
  description text check (char_length(description) <= 500),
  accent_color text not null default '#2563eb' check (accent_color ~ '^#[0-9a-fA-F]{6}$'),
  published boolean not null default false,
  show_uptime boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.status_page_components (
  status_page_id uuid not null references public.status_pages (id) on delete cascade,
  monitor_id uuid not null references public.monitors (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 80),
  sort smallint not null default 0,
  primary key (status_page_id, monitor_id)
);

-- ---------------------------------------------------------------------------
-- Maintenance windows: no incidents or alerts for the covered monitors while active.
-- ---------------------------------------------------------------------------
create table public.maintenance_windows (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  description text check (char_length(description) <= 2000),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  public boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at and ends_at - starts_at <= interval '7 days')
);
create index maintenance_windows_org_idx on public.maintenance_windows (org_id, starts_at desc);

create table public.maintenance_monitors (
  window_id uuid not null references public.maintenance_windows (id) on delete cascade,
  monitor_id uuid not null references public.monitors (id) on delete cascade,
  primary key (window_id, monitor_id)
);
create index maintenance_monitors_monitor_idx on public.maintenance_monitors (monitor_id);

create function private.in_maintenance(p_monitor uuid, p_at timestamptz default now())
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.maintenance_monitors mm
    join public.maintenance_windows w on w.id = mm.window_id
    where mm.monitor_id = p_monitor and p_at >= w.starts_at and p_at < w.ends_at)
$$;
revoke all on function private.in_maintenance(uuid, timestamptz) from public;

-- Suppress automatic incidents (and so alerts) during maintenance. State is still tracked.
create or replace function private.open_auto_incident(p_monitor public.monitors, p_cat smallint, p_status smallint)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_cause text;
begin
  if private.in_maintenance(p_monitor.id) then return null; end if;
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

-- ---------------------------------------------------------------------------
-- Org API keys: cpk_<prefix>_<secret>, SHA-256 stored, scopes read / write.
-- ---------------------------------------------------------------------------
create table public.api_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  token_prefix text not null unique check (token_prefix ~ '^[a-z0-9]{8}$'),
  token_hash bytea not null,
  scopes text[] not null check (scopes <@ array['read', 'write'] and cardinality(scopes) between 1 and 2),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_by uuid references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['status_pages', 'status_page_components', 'maintenance_windows', 'maintenance_monitors', 'api_keys'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

grant select on public.status_pages, public.status_page_components, public.maintenance_windows,
  public.maintenance_monitors to authenticated;
grant select (id, org_id, name, token_prefix, scopes, expires_at, revoked_at, last_used_at, created_by, created_at)
  on public.api_keys to authenticated;

create policy status_pages_read on public.status_pages for select to authenticated
  using (private.has_org_role(org_id, 'viewer'));
create policy status_page_components_read on public.status_page_components for select to authenticated
  using (exists (select 1 from public.status_pages p where p.id = status_page_id and private.has_org_role(p.org_id, 'viewer')));
create policy maintenance_windows_read on public.maintenance_windows for select to authenticated
  using (private.has_org_role(org_id, 'viewer'));
create policy maintenance_monitors_read on public.maintenance_monitors for select to authenticated
  using (exists (select 1 from public.maintenance_windows w where w.id = window_id and private.has_org_role(w.org_id, 'viewer')));
create policy api_keys_read on public.api_keys for select to authenticated
  using (private.has_org_role(org_id, 'admin'));

-- ---------------------------------------------------------------------------
-- Status page management (admin)
-- ---------------------------------------------------------------------------
-- p_spec: slug, title, description, accent_color, published, show_uptime
create function app.create_status_page(p_org uuid, p_spec jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform private.require_role(p_org, 'admin');
  if not private.plan_feature(p_org, 'status_pages') then
    perform private.fail('FORBIDDEN', 'Status pages are not included in your plan.');
  end if;
  if (select count(*) from public.status_pages where org_id = p_org) >= private.plan_limit(p_org, 'status_pages', 0) then
    perform private.fail('LIMIT_STATUS_PAGES', format('Your plan allows %s status page(s).', private.plan_limit(p_org, 'status_pages', 0)));
  end if;
  insert into public.status_pages (org_id, slug, title, description, accent_color, published, show_uptime, created_by)
  values (p_org, p_spec ->> 'slug', p_spec ->> 'title', p_spec ->> 'description',
          coalesce(p_spec ->> 'accent_color', '#2563eb'), coalesce((p_spec ->> 'published')::boolean, false),
          coalesce((p_spec ->> 'show_uptime')::boolean, true), auth.uid())
  returning id into v_id;
  perform private.audit(p_org, 'status_page.created', 'status_page', v_id::text, jsonb_build_object('slug', p_spec ->> 'slug'));
  return v_id;
end $$;

create function app.update_status_page(p_org uuid, p_id uuid, p_spec jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_was boolean; v_now boolean;
begin
  perform private.require_role(p_org, 'admin');
  select published into v_was from public.status_pages where id = p_id and org_id = p_org;
  if v_was is null then perform private.fail('NOT_FOUND', 'Status page not found.'); end if;
  update public.status_pages set
    slug = coalesce(p_spec ->> 'slug', slug::text),
    title = coalesce(p_spec ->> 'title', title),
    description = case when p_spec ? 'description' then p_spec ->> 'description' else description end,
    accent_color = coalesce(p_spec ->> 'accent_color', accent_color),
    published = coalesce((p_spec ->> 'published')::boolean, published),
    show_uptime = coalesce((p_spec ->> 'show_uptime')::boolean, show_uptime),
    updated_at = now()
  where id = p_id
  returning published into v_now;
  perform private.audit(p_org, case when v_now and not v_was then 'status_page.published'
                                    when v_was and not v_now then 'status_page.unpublished'
                                    else 'status_page.updated' end, 'status_page', p_id::text, p_spec);
end $$;

create function app.delete_status_page(p_org uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_role(p_org, 'admin');
  delete from public.status_pages where id = p_id and org_id = p_org;
  if not found then perform private.fail('NOT_FOUND', 'Status page not found.'); end if;
  perform private.audit(p_org, 'status_page.deleted', 'status_page', p_id::text);
end $$;

-- p_components: [{ "monitor_id", "display_name" }] in display order. Replaces the whole list.
create function app.set_status_page_components(p_org uuid, p_id uuid, p_components jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  perform private.require_role(p_org, 'admin');
  if not exists (select 1 from public.status_pages where id = p_id and org_id = p_org) then
    perform private.fail('NOT_FOUND', 'Status page not found.');
  end if;
  if jsonb_typeof(p_components) <> 'array' or jsonb_array_length(p_components) > 50 then
    perform private.fail('VALIDATION', 'At most 50 components.');
  end if;
  -- Only monitors of this org.
  if exists (select 1 from jsonb_array_elements(p_components) c
             where not exists (select 1 from public.monitors m where m.id = (c ->> 'monitor_id')::uuid and m.org_id = p_org)) then
    perform private.fail('VALIDATION', 'Every component must be a monitor of this organization.');
  end if;
  delete from public.status_page_components where status_page_id = p_id;
  insert into public.status_page_components (status_page_id, monitor_id, display_name, sort)
  select p_id, (c ->> 'monitor_id')::uuid, c ->> 'display_name', (ord - 1)::smallint
  from jsonb_array_elements(p_components) with ordinality as x(c, ord);
  get diagnostics v_n = row_count;
  update public.status_pages set updated_at = now() where id = p_id;
  perform private.audit(p_org, 'status_page.components_set', 'status_page', p_id::text, jsonb_build_object('count', v_n));
  return v_n;
end $$;

-- ---------------------------------------------------------------------------
-- Maintenance windows (member)
-- p_spec: title, description, starts_at, ends_at, public, monitor_ids[]
-- ---------------------------------------------------------------------------
create function private.set_window_monitors(p_org uuid, p_window uuid, p_ids jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_ids is null then return; end if;
  if exists (select 1 from jsonb_array_elements_text(p_ids) i
             where not exists (select 1 from public.monitors m where m.id = i::uuid and m.org_id = p_org)) then
    perform private.fail('VALIDATION', 'Every monitor must belong to this organization.');
  end if;
  delete from public.maintenance_monitors where window_id = p_window;
  insert into public.maintenance_monitors (window_id, monitor_id)
  select distinct p_window, i::uuid from jsonb_array_elements_text(p_ids) i;
end $$;
revoke all on function private.set_window_monitors(uuid, uuid, jsonb) from public;

create function app.create_maintenance(p_org uuid, p_spec jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform private.require_role(p_org, 'member');
  if (p_spec ->> 'ends_at')::timestamptz < now() then
    perform private.fail('VALIDATION', 'The window must end in the future.');
  end if;
  if (select count(*) from public.maintenance_windows where org_id = p_org and ends_at > now()) >= 20 then
    perform private.fail('VALIDATION', 'At most 20 upcoming maintenance windows.');
  end if;
  insert into public.maintenance_windows (org_id, title, description, starts_at, ends_at, public, created_by)
  values (p_org, p_spec ->> 'title', p_spec ->> 'description', (p_spec ->> 'starts_at')::timestamptz,
          (p_spec ->> 'ends_at')::timestamptz, coalesce((p_spec ->> 'public')::boolean, true), auth.uid())
  returning id into v_id;
  perform private.set_window_monitors(p_org, v_id, coalesce(p_spec -> 'monitor_ids', '[]'));
  perform private.audit(p_org, 'maintenance.created', 'maintenance', v_id::text, p_spec - 'description');
  return v_id;
end $$;

create function app.update_maintenance(p_org uuid, p_id uuid, p_spec jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_role(p_org, 'member');
  update public.maintenance_windows set
    title = coalesce(p_spec ->> 'title', title),
    description = case when p_spec ? 'description' then p_spec ->> 'description' else description end,
    starts_at = coalesce((p_spec ->> 'starts_at')::timestamptz, starts_at),
    ends_at = coalesce((p_spec ->> 'ends_at')::timestamptz, ends_at),
    public = coalesce((p_spec ->> 'public')::boolean, public)
  where id = p_id and org_id = p_org;
  if not found then perform private.fail('NOT_FOUND', 'Maintenance window not found.'); end if;
  perform private.set_window_monitors(p_org, p_id, p_spec -> 'monitor_ids');
  perform private.audit(p_org, 'maintenance.updated', 'maintenance', p_id::text, p_spec - 'description');
end $$;

create function app.delete_maintenance(p_org uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_role(p_org, 'member');
  delete from public.maintenance_windows where id = p_id and org_id = p_org;
  if not found then perform private.fail('NOT_FOUND', 'Maintenance window not found.'); end if;
  perform private.audit(p_org, 'maintenance.deleted', 'maintenance', p_id::text);
end $$;

-- ---------------------------------------------------------------------------
-- API keys (admin)
-- ---------------------------------------------------------------------------
create function app.create_api_key(p_org uuid, p_name text, p_scopes text[], p_expires_at timestamptz)
returns table (id uuid, token text)
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_prefix text; v_secret text;
begin
  perform private.require_role(p_org, 'admin');
  if (select count(*) from public.api_keys k where k.org_id = p_org and k.revoked_at is null
        and (k.expires_at is null or k.expires_at > now())) >= private.plan_limit(p_org, 'api_keys', 0) then
    perform private.fail('LIMIT_API_KEYS', format('Your plan allows %s active API key(s).', private.plan_limit(p_org, 'api_keys', 0)));
  end if;
  if p_expires_at is not null and (p_expires_at < now() + interval '1 hour' or p_expires_at > now() + interval '1 year') then
    perform private.fail('VALIDATION', 'Expiry must be between 1 hour and 1 year from now.');
  end if;
  v_prefix := lower(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 8));
  v_secret := rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  insert into public.api_keys (org_id, name, token_prefix, token_hash, scopes, expires_at, created_by)
  values (p_org, p_name, v_prefix, extensions.digest(v_secret, 'sha256'), p_scopes, p_expires_at, auth.uid())
  returning api_keys.id into v_id;
  perform private.audit(p_org, 'api_key.created', 'api_key', v_id::text,
                        jsonb_build_object('name', p_name, 'scopes', p_scopes, 'expires_at', p_expires_at));
  return query select v_id, 'cpk_' || v_prefix || '_' || v_secret;
end $$;

create function app.revoke_api_key(p_org uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_role(p_org, 'admin');
  update public.api_keys set revoked_at = coalesce(revoked_at, now()) where id = p_id and org_id = p_org;
  if not found then perform private.fail('NOT_FOUND', 'API key not found.'); end if;
  perform private.audit(p_org, 'api_key.revoked', 'api_key', p_id::text);
end $$;

-- Called by the API as anon. A key acts as its creator, inside its own org only, and only while
-- the creator is still a member. Returns nothing for any invalid key (same answer for each case).
create function app.authenticate_api_key(p_prefix text, p_secret text)
returns table (org_id uuid, user_id uuid, email text, member_role public.member_role, scopes text[])
language plpgsql security definer set search_path = '' as $$
declare k public.api_keys;
begin
  select * into k from public.api_keys where token_prefix = p_prefix;
  if k.id is null or k.token_hash <> extensions.digest(p_secret, 'sha256') or k.revoked_at is not null
     or (k.expires_at is not null and k.expires_at <= now()) then
    return;
  end if;
  -- Throttle the write: last_used_at to the minute.
  if k.last_used_at is null or k.last_used_at < now() - interval '1 minute' then
    update public.api_keys set last_used_at = now() where id = k.id;
  end if;
  return query
    select k.org_id, m.user_id, u.email::text, m.role, k.scopes
    from public.organization_members m join auth.users u on u.id = m.user_id
    where m.org_id = k.org_id and m.user_id = k.created_by;
end $$;

-- ---------------------------------------------------------------------------
-- Usage (viewer)
-- ---------------------------------------------------------------------------
create function app.get_usage(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_month timestamptz := date_trunc('month', now());
begin
  perform private.require_role(p_org, 'viewer');
  return jsonb_build_object(
    'plan_id', (select plan_id from public.subscriptions where org_id = p_org),
    'period_start', v_month,
    'items', jsonb_build_array(
      jsonb_build_object('key', 'monitors', 'used', (select count(*) from public.monitors where org_id = p_org),
                         'limit', private.plan_limit(p_org, 'monitors', 0)),
      jsonb_build_object('key', 'agents', 'used', (select count(*) from public.agents where org_id = p_org and revoked_at is null),
                         'limit', private.plan_limit(p_org, 'agents', 0)),
      jsonb_build_object('key', 'members', 'used', (select count(*) from public.organization_members where org_id = p_org),
                         'limit', private.plan_limit(p_org, 'members', 0)),
      jsonb_build_object('key', 'status_pages', 'used', (select count(*) from public.status_pages where org_id = p_org),
                         'limit', private.plan_limit(p_org, 'status_pages', 0)),
      jsonb_build_object('key', 'api_keys', 'used', (select count(*) from public.api_keys where org_id = p_org and revoked_at is null
                                                       and (expires_at is null or expires_at > now())),
                         'limit', private.plan_limit(p_org, 'api_keys', 0))),
    'activity', jsonb_build_object(
      'checks_this_month',
        coalesce((select sum(h.checks) from public.monitor_rollups_hourly h join public.monitors m on m.id = h.monitor_id
                  where m.org_id = p_org and h.hour >= v_month), 0)
        + (select count(*) from public.check_results r join public.monitors m on m.id = r.monitor_id
           where m.org_id = p_org and r.scheduled_for >= v_month
             and not exists (select 1 from public.monitor_rollups_hourly h
                             where h.monitor_id = r.monitor_id and h.hour = date_trunc('hour', r.scheduled_for))),
      'notifications_sent_this_month',
        (select count(*) from public.notification_deliveries where org_id = p_org and status = 'sent' and sent_at >= v_month),
      'agent_samples_today',
        (select count(*) from public.agent_metrics x join public.agents a on a.id = x.agent_id
         where a.org_id = p_org and x.ts >= date_trunc('day', now()))));
end $$;

-- ---------------------------------------------------------------------------
-- Public status page (anon). Privacy rules, enforced here and tested:
--   only published pages; only selected monitors, by display name; no URLs, hosts, error text,
--   status codes, response times, internal ids, member data or private incident notes.
-- ---------------------------------------------------------------------------
create function app.get_public_status(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  p public.status_pages;
  v_components jsonb;
  v_incidents jsonb;
  v_maintenance jsonb;
  v_overall text;
begin
  select * into p from public.status_pages where lower(slug::text) = lower(p_slug) and published;
  if p.id is null then return null; end if;

  with comps as (
    select c.display_name, c.sort, m.id as monitor_id,
           case when private.in_maintenance(m.id) then 'maintenance'
                when m.paused then 'unknown'
                else m.state::text end as state
    from public.status_page_components c join public.monitors m on m.id = c.monitor_id
    where c.status_page_id = p.id
  ),
  days as (
    select h.monitor_id, date_trunc('day', h.hour) as day, sum(h.checks) as checks, sum(h.failures) as failures
    from public.monitor_rollups_hourly h
    where h.monitor_id in (select monitor_id from comps) and h.hour >= date_trunc('day', now()) - interval '29 days'
    group by 1, 2
    union all
    -- Hours not rolled up yet (the current one, or a maintenance run that has not happened).
    select r.monitor_id, date_trunc('day', r.scheduled_for), count(*), count(*) filter (where not r.ok)
    from public.check_results r
    where r.monitor_id in (select monitor_id from comps) and r.scheduled_for >= date_trunc('day', now()) - interval '29 days'
      and not exists (select 1 from public.monitor_rollups_hourly h
                      where h.monitor_id = r.monitor_id and h.hour = date_trunc('hour', r.scheduled_for))
    group by 1, 2
  ),
  daily as (
    select monitor_id, day, sum(checks) as checks, sum(failures) as failures from days group by 1, 2
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', c.display_name,
           'state', case when c.state in ('up', 'degraded', 'down', 'maintenance') then c.state else 'unknown' end,
           'uptime_30d', case when p.show_uptime then
              (select round(100 * (1 - sum(d.failures)::numeric / nullif(sum(d.checks), 0)), 3) from daily d where d.monitor_id = c.monitor_id) end,
           'days', case when p.show_uptime then coalesce((
              select jsonb_agg(jsonb_build_object('date', to_char(d.day, 'YYYY-MM-DD'),
                                                  'uptime', round(100 * (1 - d.failures::numeric / nullif(d.checks, 0)), 2))
                               order by d.day)
              from daily d where d.monitor_id = c.monitor_id), '[]'::jsonb) end)
         order by c.sort), '[]'::jsonb),
         case when bool_or(c.state = 'down') then 'major_outage'
              when bool_or(c.state = 'degraded') then 'degraded'
              when bool_or(c.state = 'maintenance') then 'maintenance'
              when count(*) = 0 or bool_and(c.state = 'unknown') then 'unknown'
              else 'operational' end
    into v_components, v_overall
  from comps c;

  -- Incidents on selected monitors from the last 14 days that have at least one public update.
  -- The title is built from the component's display name; internal titles and causes stay private.
  select coalesce(jsonb_agg(x order by x ->> 'started_at' desc), '[]'::jsonb) into v_incidents
  from (
    select jsonb_build_object(
             'title', c.display_name || case when i.status = 'resolved' then ': resolved incident' else ': ongoing incident' end,
             'status', i.status,
             'started_at', i.started_at,
             'resolved_at', i.resolved_at,
             'updates', (select jsonb_agg(jsonb_build_object('body', e.body, 'at', e.created_at) order by e.id desc)
                         from public.incident_events e where e.incident_id = i.id and e.public)) as x
    from public.incidents i
    join public.status_page_components c on c.monitor_id = i.monitor_id and c.status_page_id = p.id
    where i.started_at > now() - interval '14 days'
      and exists (select 1 from public.incident_events e where e.incident_id = i.id and e.public)
    limit 20
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
           'title', w.title, 'description', w.description, 'starts_at', w.starts_at, 'ends_at', w.ends_at,
           'components', (select jsonb_agg(c.display_name order by c.sort) from public.maintenance_monitors mm
                          join public.status_page_components c on c.monitor_id = mm.monitor_id and c.status_page_id = p.id
                          where mm.window_id = w.id)) order by w.starts_at), '[]'::jsonb)
    into v_maintenance
  from public.maintenance_windows w
  where w.org_id = p.org_id and w.public and w.ends_at > now() and w.starts_at < now() + interval '14 days'
    and exists (select 1 from public.maintenance_monitors mm join public.status_page_components c
                  on c.monitor_id = mm.monitor_id and c.status_page_id = p.id where mm.window_id = w.id);

  return jsonb_build_object(
    'title', p.title,
    'description', p.description,
    'accent_color', p.accent_color,
    'status', v_overall,
    'components', v_components,
    'incidents', v_incidents,
    'maintenance', v_maintenance,
    'generated_at', now());
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'app.create_status_page(uuid, jsonb)', 'app.update_status_page(uuid, uuid, jsonb)', 'app.delete_status_page(uuid, uuid)',
    'app.set_status_page_components(uuid, uuid, jsonb)', 'app.create_maintenance(uuid, jsonb)',
    'app.update_maintenance(uuid, uuid, jsonb)', 'app.delete_maintenance(uuid, uuid)',
    'app.create_api_key(uuid, text, text[], timestamptz)', 'app.revoke_api_key(uuid, uuid)', 'app.get_usage(uuid)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function app.authenticate_api_key(text, text), app.get_public_status(text) from public;
grant execute on function app.authenticate_api_key(text, text), app.get_public_status(text) to anon;
