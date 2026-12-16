import type { TestProject } from 'vitest/node';
import { buildTestDb, withCredentials } from '../../../packages/db/test/build-test-db';

/**
 * Builds a throwaway database for API integration tests: Supabase stand-in + all migrations,
 * then gives the `cloudpulse_api` role a login so tests connect exactly like the Worker does.
 * Requires a Postgres server: TEST_DATABASE_ADMIN_URL (default postgres://postgres:postgres@localhost:5432/postgres).
 */
export const TEST_DB = 'cloudpulse_api_test';
export const API_ROLE_PASSWORD = 'api-test-only';

declare module 'vitest' {
  export interface ProvidedContext {
    apiDatabaseUrl: string;
    adminDatabaseUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const adminUrl =
    process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
  const dbUrl = await buildTestDb(TEST_DB, adminUrl, { cloudpulse_api: API_ROLE_PASSWORD });
  project.provide('apiDatabaseUrl', withCredentials(dbUrl, 'cloudpulse_api', API_ROLE_PASSWORD));
  project.provide('adminDatabaseUrl', dbUrl);
}
