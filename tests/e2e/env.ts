/** Fixed, test-only values for the end-to-end stack. Nothing here is a real secret. */
export const ADMIN_URL =
  process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
export const DB_NAME = 'cloudpulse_e2e';
export const DB_URL = ADMIN_URL.replace(/\/[^/]*$/, `/${DB_NAME}`);
export const AUTH_PORT = 54399;
export const API_PORT = 8790;
export const WEB_PORT = 5180;
export const AUTH_URL = `http://localhost:${AUTH_PORT}`;
export const API_URL = `http://localhost:${API_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
export const JWT_SECRET = 'e2e-only-jwt-secret-at-least-32-characters-long';
export const CHANNEL_KEY = Buffer.from(
  Array.from({ length: 32 }, (_, i) => (i * 7) % 256),
).toString('base64');

function withCreds(url: string, user: string, pw: string) {
  const u = new URL(url);
  u.username = user;
  u.password = pw;
  return u.toString();
}
export const API_DB_URL = withCreds(DB_URL, 'cloudpulse_api', 'api-e2e-only');
export const WORKER_DB_URL = withCreds(DB_URL, 'cloudpulse_worker', 'worker-e2e-only');
