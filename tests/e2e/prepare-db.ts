import { buildTestDb } from '../../packages/db/test/build-test-db.ts';
import { ADMIN_URL, DB_NAME } from './env.ts';

/** Fresh database with every migration, and logins for the API and worker roles. */
export async function prepareDatabase() {
  await buildTestDb(DB_NAME, ADMIN_URL, {
    cloudpulse_api: 'api-e2e-only',
    cloudpulse_worker: 'worker-e2e-only',
  });
}
