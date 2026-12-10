import { defineConfig, devices } from '@playwright/test';
import {
  API_DB_URL,
  API_PORT,
  API_URL,
  AUTH_URL,
  CHANNEL_KEY,
  JWT_SECRET,
  WEB_PORT,
  WEB_URL,
} from './env.ts';

const apiVars = {
  DATABASE_URL: API_DB_URL,
  SUPABASE_URL: AUTH_URL,
  SUPABASE_JWT_SECRET: JWT_SECRET,
  ALLOWED_ORIGINS: WEB_URL,
  APP_ORIGIN: WEB_URL,
  CHANNEL_SECRET_KEY: CHANNEL_KEY,
};

/**
 * End-to-end: real web app (Vite), real API (wrangler dev / workerd), real Postgres with all migrations,
 * a fake Supabase Auth, and the real monitor/notification code driven from the test with fake outbound fetch.
 */
export default defineConfig({
  testDir: './specs',
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: WEB_URL, trace: 'off', ...devices['Desktop Chrome'] },
  webServer: [
    {
      command: 'node fake-auth.ts',
      url: `${AUTH_URL}/auth/v1/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      ignoreHTTPSErrors: true,
    },
    {
      command: `pnpm --filter @cloudpulse/api exec wrangler dev --port ${API_PORT} --ip 127.0.0.1 ${Object.entries(
        apiVars,
      )
        .map(([k, v]) => `--var ${k}:${v}`)
        .join(' ')}`,
      url: `${API_URL}/healthz`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { WRANGLER_SEND_METRICS: 'false' },
    },
    {
      command: `pnpm --filter @cloudpulse/web exec vite --port ${WEB_PORT} --strictPort`,
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        VITE_SUPABASE_URL: AUTH_URL,
        VITE_SUPABASE_PUBLISHABLE_KEY: 'e2e-anon-key',
        VITE_API_URL: API_URL,
      },
    },
  ],
});
