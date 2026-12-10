import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';

/**
 * Builds a throwaway database for API integration tests: Supabase stand-in + all migrations,
 * then gives the `cloudpulse_api` role a login so tests connect exactly like the Worker does.
 * Requires a Postgres server: TEST_DATABASE_ADMIN_URL (default postgres://postgres:postgres@localhost:5432/postgres).
 */
export const TEST_DB = 'cloudpulse_api_test';
export const API_ROLE_PASSWORD = 'api-test-only';

import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    apiDatabaseUrl: string;
    adminDatabaseUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const adminUrl =
    process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${TEST_DB} with (force)`);
  await admin.unsafe(`create database ${TEST_DB}`);
  await admin.end();

  const dbUrl = adminUrl.replace(/\/[^/]*$/, `/${TEST_DB}`);
  const sql = postgres(dbUrl, { max: 1, onnotice: () => {} });
  const dbDir = join(import.meta.dirname, '../../../packages/db');
  await sql.unsafe(readFileSync(join(dbDir, 'test/supabase_stub.sql'), 'utf8'));
  const migrations = readdirSync(join(dbDir, 'supabase/migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const f of migrations)
    await sql.unsafe(readFileSync(join(dbDir, 'supabase/migrations', f), 'utf8'));
  await sql.unsafe(`alter role cloudpulse_api login password '${API_ROLE_PASSWORD}'`);
  await sql.end();

  const u = new URL(dbUrl);
  u.username = 'cloudpulse_api';
  u.password = API_ROLE_PASSWORD;
  project.provide('apiDatabaseUrl', u.toString());
  project.provide('adminDatabaseUrl', dbUrl);
}
