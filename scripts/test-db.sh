#!/usr/bin/env bash
# Runs the pgTAP suite against a throwaway database on a plain Postgres server.
# Usage: DATABASE_ADMIN_URL=postgres://postgres:postgres@localhost:5432/postgres scripts/test-db.sh
# With the Supabase CLI running locally you can instead use: (cd packages/db && supabase test db)
set -euo pipefail

ADMIN_URL="${DATABASE_ADMIN_URL:-postgres://postgres:postgres@localhost:5432/postgres}"
DB_NAME="${TEST_DB_NAME:-cloudpulse_test}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB_DIR="$ROOT/packages/db"
TEST_URL="${ADMIN_URL%/*}/$DB_NAME"

psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q -c "drop database if exists $DB_NAME with (force)" -c "create database $DB_NAME"

psql "$TEST_URL" -v ON_ERROR_STOP=1 -q -f "$DB_DIR/test/supabase_stub.sql"
for f in "$DB_DIR"/supabase/migrations/*.sql; do
  echo "applying $(basename "$f")"
  psql "$TEST_URL" -v ON_ERROR_STOP=1 -q -f "$f"
done
psql "$TEST_URL" -v ON_ERROR_STOP=1 -q -c "create extension if not exists pgtap with schema extensions" \
  -c "alter database $DB_NAME set search_path = public, extensions"

pg_prove --dbname "$TEST_URL" --ext .sql "$DB_DIR"/supabase/tests/
