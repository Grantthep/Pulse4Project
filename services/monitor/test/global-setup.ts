import type { TestProject } from 'vitest/node';
import { buildTestDb, withCredentials } from '../../../packages/db/test/build-test-db';

declare module 'vitest' {
  export interface ProvidedContext {
    workerDatabaseUrl: string;
    adminDatabaseUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const adminUrl =
    process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
  const dbUrl = await buildTestDb('cloudpulse_monitor_test', adminUrl, {
    cloudpulse_worker: 'worker-test-only',
  });
  project.provide(
    'workerDatabaseUrl',
    withCredentials(dbUrl, 'cloudpulse_worker', 'worker-test-only'),
  );
  project.provide('adminDatabaseUrl', dbUrl);
}
