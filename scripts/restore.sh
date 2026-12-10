#!/usr/bin/env bash
# Restores an encrypted CloudPulse backup (from .github/workflows/backup.yml) into a database you choose.
#
# The target must be a FRESH database that already has the schema:
#   - a new Supabase project after `supabase db push`, or
#   - locally: the Supabase CLI stack after `supabase db reset`.
# Only data is restored; the schema always comes from the migrations in git.
#
# Usage: scripts/restore.sh <backup.tar.age> <age-identity-file> <target-database-url>
set -euo pipefail
if [ $# -ne 3 ]; then
  echo "usage: $0 <backup.tar.age> <age-identity-file> <target-database-url>" >&2
  exit 2
fi
backup=$1 identity=$2 target=$3
case "$target" in
  *supabase.co*|*supabase.com*)
    read -r -p "Target looks like a hosted Supabase database. Type RESTORE to continue: " ok
    [ "$ok" = "RESTORE" ] || { echo "aborted"; exit 1; } ;;
esac
existing=$(psql "$target" -Atc "select count(*) from public.organizations")
if [ "$existing" != "0" ]; then
  echo "Target already has $existing organizations. Restore only into a fresh database." >&2
  exit 1
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
age --decrypt --identity "$identity" "$backup" | tar -C "$tmp" -xf -

# Rows that the migrations seed (plans, settings) are replaced by the backup's copy.
psql "$target" -q -v ON_ERROR_STOP=1 -c "truncate public.plans, private.system_settings cascade"
existing_users=$(psql "$target" -Atc "select count(*) from auth.users")
if [ "$existing_users" = "0" ]; then
  pg_restore --dbname="$target" --data-only --disable-triggers --no-owner --no-privileges \
    --single-transaction --exit-on-error "$tmp/auth_users.dump"
else
  echo "Target already has $existing_users auth users (e.g. you signed up); skipping auth.users." >&2
fi
pg_restore --dbname="$target" --data-only --disable-triggers --no-owner --no-privileges \
  --single-transaction --exit-on-error "$tmp/app.dump"

echo "Restored. Row counts:"
psql "$target" -Atc "
  select 'auth.users', count(*) from auth.users union all
  select 'organizations', count(*) from public.organizations union all
  select 'monitors', count(*) from public.monitors union all
  select 'check_results', count(*) from public.check_results union all
  select 'incidents', count(*) from public.incidents union all
  select 'notification_channels', count(*) from public.notification_channels union all
  select 'audit_logs', count(*) from public.audit_logs"
