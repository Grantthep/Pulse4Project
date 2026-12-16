import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';

/**
 * Creates a throwaway database with the Supabase stand-in and every migration applied.
 * Used by the API and monitor Worker integration tests. Returns the admin URL of the new database.
 */
export async function buildTestDb(
  name: string,
  adminUrl: string,
  logins: Record<string, string> = {},
): Promise<string> {
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${name} with (force)`);
  await admin.unsafe(`create database ${name}`);
  await admin.end();

  const dbUrl = adminUrl.replace(/\/[^/]*$/, `/${name}`);
  const sql = postgres(dbUrl, { max: 1, onnotice: () => {} });
  const dbDir = join(import.meta.dirname, '..');
  await sql.unsafe(readFileSync(join(dbDir, 'test/supabase_stub.sql'), 'utf8'));
  const migrations = readdirSync(join(dbDir, 'supabase/migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const f of migrations)
    await sql.unsafe(readFileSync(join(dbDir, 'supabase/migrations', f), 'utf8'));
  for (const [role, password] of Object.entries(logins)) {
    await sql.unsafe(`alter role ${role} login password '${password}'`);
  }
  await sql.end();
  return dbUrl;
}

export function withCredentials(url: string, user: string, password: string): string {
  const u = new URL(url);
  u.username = user;
  u.password = password;
  return u.toString();
}
