-- CloudPulse Phase 1: tenancy foundation.
-- Tables live in `public` with RLS forced and read-only grants; every mutation goes through
-- SECURITY DEFINER functions in the `app` schema, which is not exposed by PostgREST.
-- Helper functions used by policies live in `private`.

create extension if not exists citext with schema extensions;
create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
create schema if not exists app;
revoke all on schema private from public;
revoke all on schema app from public;
grant usage on schema private to authenticated;
grant usage on schema app to authenticated;

create type public.member_role as enum ('viewer', 'member', 'admin', 'owner');

-- ---------------------------------------------------------------------------
-- System settings (operator-controlled limits). Not readable by users.
-- ---------------------------------------------------------------------------
create table private.system_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

insert into private.system_settings (key, value) values
  ('max_users', '20'),
  ('max_orgs_per_user', '3'),
  ('invitation_ttl_days', '7');

create function private.setting_int(p_key text, p_default int)
returns int language sql stable security definer set search_path = '' as $$
  select coalesce((select (value #>> '{}')::int from private.system_settings where key = p_key), p_default)
$$;

-- ---------------------------------------------------------------------------
-- Plans and profiles
-- ---------------------------------------------------------------------------
create table public.plans (
  id text primary key,
  name text not null,
  assignable boolean not null default false,
  limits jsonb not null,
  features jsonb not null default '{}'::jsonb
);

-- Only "beta" can be assigned. The others are the master plan's targets, kept for the
-- entitlement model; no payments exist (docs/PRD.md §6.10).
insert into public.plans (id, name, assignable, limits, features) values
  ('beta', 'Beta', true,
   '{"monitors": 5, "min_interval_s": 300, "raw_retention_days": 7, "rollup_retention_days": 30, "agents": 1, "members": 5, "status_pages": 1}',
   '{"server_monitoring": true, "status_pages": true, "ai": false}'),
  ('free', 'Free', false,
   '{"monitors": 5, "min_interval_s": 300, "raw_retention_days": 7, "rollup_retention_days": 30, "agents": 0, "members": 1, "status_pages": 0}',
   '{"server_monitoring": false, "status_pages": false, "ai": false}'),
  ('pro', 'Pro', false,
   '{"monitors": 50, "min_interval_s": 60, "raw_retention_days": 90, "rollup_retention_days": 365, "agents": 10, "members": 5, "status_pages": 3}',
   '{"server_monitoring": true, "status_pages": true, "ai": false}'),
  ('business', 'Business', false,
   '{"monitors": 200, "min_interval_s": 30, "raw_retention_days": 180, "rollup_retention_days": 730, "agents": 50, "members": 50, "status_pages": 10}',
   '{"server_monitoring": true, "status_pages": true, "ai": true}');

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email extensions.citext,
  display_name text check (char_length(display_name) between 1 and 80),
  time_zone text not null default 'UTC' check (char_length(time_zone) <= 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Organizations and membership
-- ---------------------------------------------------------------------------
create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 80),
  slug extensions.citext not null unique
    check (slug::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug::text) between 3 and 40),
  created_by uuid references auth.users (id) on delete set null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.organization_members (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.member_role not null,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index organization_members_user_idx on public.organization_members (user_id);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  email extensions.citext not null check (char_length(email::text) <= 254),
  role public.member_role not null check (role <> 'owner'),
  token_hash bytea not null unique,
  invited_by uuid references auth.users (id) on delete set null,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index invitations_one_pending_per_email
  on public.invitations (org_id, email) where accepted_at is null and revoked_at is null;

create table public.subscriptions (
  org_id uuid primary key references public.organizations (id) on delete cascade,
  plan_id text not null references public.plans (id),
  provider text not null default 'none' check (provider in ('none')),
  status text not null default 'active' check (status in ('active', 'canceled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.usage_counters (
  org_id uuid not null references public.organizations (id) on delete cascade,
  metric text not null,
  period date not null,
  value bigint not null default 0 check (value >= 0),
  primary key (org_id, metric, period)
);

create table public.audit_logs (
  id bigint generated always as identity primary key,
  org_id uuid references public.organizations (id) on delete cascade,
  actor_user_id uuid,
  action text not null,
  target_type text,
  target_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_org_created_idx on public.audit_logs (org_id, id desc);

-- ---------------------------------------------------------------------------
-- Policy helpers
-- ---------------------------------------------------------------------------
create function private.has_org_role(p_org uuid, p_min public.member_role)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.organization_members m
    where m.org_id = p_org and m.user_id = (select auth.uid()) and m.role >= p_min
  )
$$;

create function private.shares_org_with(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.organization_members mine
    join public.organization_members theirs on theirs.org_id = mine.org_id
    where mine.user_id = (select auth.uid()) and theirs.user_id = p_user
  )
$$;

revoke all on function private.has_org_role(uuid, public.member_role) from public;
revoke all on function private.shares_org_with(uuid) from public;
revoke all on function private.setting_int(text, int) from public;
grant execute on function private.has_org_role(uuid, public.member_role) to authenticated;
grant execute on function private.shares_org_with(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Row-level security. Supabase grants broad default privileges on public tables, so revoke
-- everything first and grant back only reads (plus the two profile columns users may edit).
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['plans', 'profiles', 'organizations', 'organization_members',
                           'invitations', 'subscriptions', 'usage_counters', 'audit_logs']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

grant select on public.plans to anon, authenticated;
grant select on public.profiles, public.organizations, public.organization_members,
  public.invitations, public.subscriptions, public.usage_counters, public.audit_logs to authenticated;
grant update (display_name, time_zone) on public.profiles to authenticated;

create policy plans_read on public.plans for select to anon, authenticated using (true);

create policy profiles_read on public.profiles for select to authenticated
  using (id = (select auth.uid()) or private.shares_org_with(id));
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy organizations_read on public.organizations for select to authenticated
  using (private.has_org_role(id, 'viewer'));
create policy members_read on public.organization_members for select to authenticated
  using (private.has_org_role(org_id, 'viewer'));
create policy invitations_read on public.invitations for select to authenticated
  using (private.has_org_role(org_id, 'admin'));
create policy subscriptions_read on public.subscriptions for select to authenticated
  using (private.has_org_role(org_id, 'viewer'));
create policy usage_read on public.usage_counters for select to authenticated
  using (private.has_org_role(org_id, 'viewer'));
create policy audit_read on public.audit_logs for select to authenticated
  using (org_id is not null and private.has_org_role(org_id, 'admin'));

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
create function private.touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger profiles_touch before update on public.profiles
  for each row execute function private.touch_updated_at();
create trigger organizations_touch before update on public.organizations
  for each row execute function private.touch_updated_at();

-- Beta capacity: refuse new auth users beyond max_users. Supabase Auth surfaces this as a
-- sign-up error; the web app explains it.
create function private.enforce_user_cap() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from auth.users) >= private.setting_int('max_users', 20) then
    raise exception 'BETA_FULL' using detail = 'The beta is full.';
  end if;
  return new;
end $$;

create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email,
          nullif(left(coalesce(new.raw_user_meta_data ->> 'display_name',
                               new.raw_user_meta_data ->> 'full_name', ''), 80), ''));
  return new;
end $$;

create function private.sync_user_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set email = new.email where id = new.id;
  return new;
end $$;

create trigger cloudpulse_user_cap before insert on auth.users
  for each row execute function private.enforce_user_cap();
create trigger cloudpulse_new_user after insert on auth.users
  for each row execute function private.handle_new_user();
create trigger cloudpulse_user_email after update of email on auth.users
  for each row execute function private.sync_user_email();

-- ---------------------------------------------------------------------------
-- Audit helper (not callable by users directly)
-- ---------------------------------------------------------------------------
create function private.audit(p_org uuid, p_action text, p_target_type text, p_target_id text,
                              p_metadata jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.audit_logs (org_id, actor_user_id, action, target_type, target_id, metadata)
  values (p_org, (select auth.uid()), p_action, p_target_type, p_target_id, coalesce(p_metadata, '{}'::jsonb));
$$;
revoke all on function private.audit(uuid, text, text, text, jsonb) from public;

-- Raises a stable application error. `code` is the message, read by the API.
create function private.fail(p_code text, p_detail text) returns void
language plpgsql as $$
begin
  raise exception '%', p_code using errcode = 'P0001', detail = p_detail;
end $$;

create function private.require_user() returns uuid
language plpgsql stable as $$
declare v uuid := auth.uid();
begin
  if v is null then perform private.fail('UNAUTHENTICATED', 'Sign in required.'); end if;
  return v;
end $$;

create function private.require_role(p_org uuid, p_min public.member_role) returns public.member_role
language plpgsql stable security definer set search_path = '' as $$
declare v_role public.member_role;
begin
  select role into v_role from public.organization_members
  where org_id = p_org and user_id = auth.uid();
  if v_role is null then
    perform private.fail('NOT_FOUND', 'Organization not found.');
  end if;
  if v_role < p_min then
    perform private.fail('FORBIDDEN', format('Requires the %s role.', p_min));
  end if;
  return v_role;
end $$;

-- ---------------------------------------------------------------------------
-- Application functions (the only write path for users)
-- ---------------------------------------------------------------------------
create function app.create_organization(p_name text, p_slug text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_org uuid;
begin
  if (select count(*) from public.organization_members where user_id = v_user)
     >= private.setting_int('max_orgs_per_user', 3) then
    perform private.fail('LIMIT_ORGS', 'You have reached the maximum number of organizations.');
  end if;
  insert into public.organizations (name, slug, created_by)
  values (p_name, lower(p_slug), v_user) returning id into v_org;
  insert into public.organization_members (org_id, user_id, role) values (v_org, v_user, 'owner');
  insert into public.subscriptions (org_id, plan_id) values (v_org, 'beta');
  perform private.audit(v_org, 'org.created', 'organization', v_org::text,
                        jsonb_build_object('name', p_name, 'slug', lower(p_slug)));
  return v_org;
end $$;

create function app.update_organization(p_org uuid, p_name text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_old text;
begin
  perform private.require_role(p_org, 'admin');
  select name into v_old from public.organizations where id = p_org;
  update public.organizations set name = p_name where id = p_org;
  perform private.audit(p_org, 'org.updated', 'organization', p_org::text,
                        jsonb_build_object('name', jsonb_build_object('from', v_old, 'to', p_name)));
end $$;

create function app.delete_organization(p_org uuid, p_confirm text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_slug text;
begin
  perform private.require_role(p_org, 'owner');
  select slug::text into v_slug from public.organizations where id = p_org;
  if p_confirm is distinct from v_slug then
    perform private.fail('VALIDATION', 'Type the organization slug to confirm deletion.');
  end if;
  delete from public.organizations where id = p_org;
end $$;

create function private.owner_count(p_org uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select count(*) from public.organization_members where org_id = p_org and role = 'owner'
$$;

create function app.set_member_role(p_org uuid, p_user uuid, p_role public.member_role)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_actor public.member_role := private.require_role(p_org, 'admin');
  v_current public.member_role;
begin
  select role into v_current from public.organization_members
  where org_id = p_org and user_id = p_user for update;
  if v_current is null then perform private.fail('NOT_FOUND', 'Member not found.'); end if;
  if (p_role = 'owner' or v_current = 'owner') and v_actor <> 'owner' then
    perform private.fail('FORBIDDEN', 'Only owners can grant or remove the owner role.');
  end if;
  if v_current = 'owner' and p_role <> 'owner' and private.owner_count(p_org) <= 1 then
    perform private.fail('LAST_OWNER', 'An organization must keep at least one owner.');
  end if;
  if v_current = p_role then return; end if;
  update public.organization_members set role = p_role where org_id = p_org and user_id = p_user;
  perform private.audit(p_org, 'member.role_changed', 'user', p_user::text,
                        jsonb_build_object('from', v_current, 'to', p_role));
end $$;

create function app.remove_member(p_org uuid, p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := private.require_user();
  v_actor public.member_role;
  v_current public.member_role;
begin
  v_actor := private.require_role(p_org, case when p_user = v_me then 'viewer' else 'admin' end::public.member_role);
  select role into v_current from public.organization_members
  where org_id = p_org and user_id = p_user for update;
  if v_current is null then perform private.fail('NOT_FOUND', 'Member not found.'); end if;
  if v_current = 'owner' and p_user <> v_me and v_actor <> 'owner' then
    perform private.fail('FORBIDDEN', 'Only owners can remove an owner.');
  end if;
  if v_current = 'owner' and private.owner_count(p_org) <= 1 then
    perform private.fail('LAST_OWNER', 'An organization must keep at least one owner.');
  end if;
  delete from public.organization_members where org_id = p_org and user_id = p_user;
  perform private.audit(p_org, case when p_user = v_me then 'member.left' else 'member.removed' end,
                        'user', p_user::text, jsonb_build_object('role', v_current));
end $$;

create function app.create_invitation(p_org uuid, p_email text, p_role public.member_role)
returns table (id uuid, token text, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_token text;
  v_id uuid;
  v_expires timestamptz := now() + make_interval(days => private.setting_int('invitation_ttl_days', 7));
begin
  perform private.require_role(p_org, 'admin');
  if p_role = 'owner' then perform private.fail('VALIDATION', 'Invite as admin, then promote.'); end if;
  if exists (select 1 from public.organization_members m join public.profiles p on p.id = m.user_id
             where m.org_id = p_org and p.email = p_email::extensions.citext) then
    perform private.fail('CONFLICT', 'That person is already a member.');
  end if;
  -- Re-inviting replaces any pending invitation for the same address.
  update public.invitations i set revoked_at = now()
  where i.org_id = p_org and i.email = p_email::extensions.citext
    and i.accepted_at is null and i.revoked_at is null;
  v_token := 'cpi_' || rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  insert into public.invitations (org_id, email, role, token_hash, invited_by, expires_at)
  values (p_org, lower(p_email), p_role, extensions.digest(v_token, 'sha256'), auth.uid(), v_expires)
  returning invitations.id into v_id;
  perform private.audit(p_org, 'invitation.created', 'invitation', v_id::text,
                        jsonb_build_object('email', lower(p_email), 'role', p_role));
  return query select v_id, v_token, v_expires;
end $$;

create function app.revoke_invitation(p_org uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_role(p_org, 'admin');
  update public.invitations set revoked_at = now()
  where id = p_id and org_id = p_org and accepted_at is null and revoked_at is null;
  if not found then perform private.fail('NOT_FOUND', 'Invitation not found.'); end if;
  perform private.audit(p_org, 'invitation.revoked', 'invitation', p_id::text);
end $$;

-- Invitations are bound to the invited email address: the signed-in user's email must match.
create function app.accept_invitation(p_token text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_email extensions.citext;
  v_inv public.invitations;
begin
  select email into v_email from public.profiles where id = v_user;
  select * into v_inv from public.invitations
  where token_hash = extensions.digest(p_token, 'sha256') for update;
  if v_inv.id is null or v_inv.revoked_at is not null or v_inv.accepted_at is not null
     or v_inv.expires_at < now() or v_email is null or v_inv.email <> v_email then
    perform private.fail('INVITE_INVALID', 'This invitation is invalid, expired or for a different email address.');
  end if;
  if (select count(*) from public.organization_members where user_id = v_user)
     >= private.setting_int('max_orgs_per_user', 3)
     and not exists (select 1 from public.organization_members where org_id = v_inv.org_id and user_id = v_user) then
    perform private.fail('LIMIT_ORGS', 'You have reached the maximum number of organizations.');
  end if;
  insert into public.organization_members (org_id, user_id, role)
  values (v_inv.org_id, v_user, v_inv.role)
  on conflict (org_id, user_id) do nothing;
  update public.invitations set accepted_at = now(), accepted_by = v_user where id = v_inv.id;
  perform private.audit(v_inv.org_id, 'invitation.accepted', 'invitation', v_inv.id::text,
                        jsonb_build_object('role', v_inv.role));
  return v_inv.org_id;
end $$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'app'
  loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'private'
             and p.proname in ('fail', 'require_user', 'require_role', 'owner_count', 'touch_updated_at',
                               'enforce_user_cap', 'handle_new_user', 'sync_user_email')
  loop
    execute format('revoke all on function %s from public', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Role used by the API Worker's database connection. It has no BYPASSRLS; per transaction
-- it sets the JWT claims and switches to `authenticated`. Give it LOGIN and a password
-- outside migrations (see docs/SETUP.md) so no credential lives in git.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cloudpulse_api') then
    create role cloudpulse_api nologin noinherit;
  end if;
end $$;
grant authenticated to cloudpulse_api;
