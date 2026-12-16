/**
 * Minimal stand-in for Supabase Auth (GoTrue), for end-to-end tests only.
 * Implements the endpoints supabase-js uses here: signup (email confirmation required),
 * password sign-in, refresh, user and logout. POST /__confirm marks an email confirmed,
 * standing in for clicking the link in the confirmation email.
 * Users are written to auth.users in the e2e database, exactly like Supabase does.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import postgres from 'postgres';
import { AUTH_PORT, AUTH_URL, DB_URL, JWT_SECRET } from './env.ts';
import { prepareDatabase } from './prepare-db.ts';

await prepareDatabase();
const sql = postgres(DB_URL, { max: 2, onnotice: () => {} });
const users = new Map<string, { id: string; password: string; confirmed: boolean; name: string }>();
const refresh = new Map<string, string>();
const key = new TextEncoder().encode(JWT_SECRET);

async function session(email: string) {
  const u = users.get(email)!;
  const access = await new SignJWT({ email, role: 'authenticated', aud: 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(u.id)
    .setIssuer(`${AUTH_URL}/auth/v1`)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key);
  const rt = randomUUID();
  refresh.set(rt, email);
  return {
    access_token: access,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: rt,
    user: userJson(email),
  };
}

function userJson(email: string) {
  const u = users.get(email)!;
  return {
    id: u.id,
    aud: 'authenticated',
    role: 'authenticated',
    email,
    email_confirmed_at: u.confirmed ? new Date().toISOString() : null,
    user_metadata: { display_name: u.name },
    app_metadata: { provider: 'email' },
    created_at: new Date().toISOString(),
  };
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let s = '';
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : {};
}

function send(res: ServerResponse, status: number, json: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(json));
}

createServer(async (req, res) => {
  res.setHeader('access-control-allow-origin', req.headers.origin ?? '*');
  res.setHeader(
    'access-control-allow-headers',
    'apikey, authorization, content-type, x-client-info, x-supabase-api-version',
  );
  res.setHeader('access-control-allow-methods', 'GET, POST, PUT, OPTIONS');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const url = new URL(req.url ?? '/', AUTH_URL);
  try {
    if (url.pathname === '/auth/v1/signup' && req.method === 'POST') {
      const b = await body(req);
      const email = String(b.email).toLowerCase();
      if (users.has(email))
        return send(res, 422, {
          code: 422,
          error_code: 'user_already_exists',
          msg: 'User already registered',
        });
      const name = String((b.data as { display_name?: string } | undefined)?.display_name ?? '');
      const [row] = await sql<{ id: string }[]>`
        insert into auth.users (email, raw_user_meta_data) values (${email}, ${sql.json({ display_name: name })}) returning id`;
      users.set(email, { id: row!.id, password: String(b.password), confirmed: false, name });
      return send(res, 200, userJson(email)); // no session: email confirmation required
    }
    if (url.pathname === '/__confirm' && req.method === 'POST') {
      const email = String((await body(req)).email).toLowerCase();
      const u = users.get(email);
      if (!u) return send(res, 404, {});
      u.confirmed = true;
      return send(res, 200, {});
    }
    if (url.pathname === '/auth/v1/token' && req.method === 'POST') {
      const b = await body(req);
      if (url.searchParams.get('grant_type') === 'password') {
        const email = String(b.email).toLowerCase();
        const u = users.get(email);
        if (!u || u.password !== b.password)
          return send(res, 400, {
            error: 'invalid_grant',
            error_description: 'Invalid login credentials',
            error_code: 'invalid_credentials',
            msg: 'Invalid login credentials',
          });
        if (!u.confirmed)
          return send(res, 400, { error_code: 'email_not_confirmed', msg: 'Email not confirmed' });
        return send(res, 200, await session(email));
      }
      if (url.searchParams.get('grant_type') === 'refresh_token') {
        const email = refresh.get(String(b.refresh_token));
        if (!email)
          return send(res, 400, {
            error_code: 'refresh_token_not_found',
            msg: 'Invalid Refresh Token',
          });
        return send(res, 200, await session(email));
      }
    }
    if (url.pathname === '/auth/v1/user' && req.method === 'GET') {
      try {
        const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
        const { payload } = await jwtVerify(token, key);
        const email = [...users.entries()].find(([, u]) => u.id === payload.sub)?.[0];
        return email ? send(res, 200, userJson(email)) : send(res, 401, { msg: 'no user' });
      } catch {
        return send(res, 401, { msg: 'invalid token' });
      }
    }
    if (url.pathname === '/auth/v1/health') return send(res, 200, { name: 'fake-auth' });
    if (url.pathname === '/auth/v1/logout') return res.writeHead(204).end();
    send(res, 404, { msg: `fake-auth: ${req.method} ${url.pathname} not implemented` });
  } catch (e) {
    console.error('fake-auth error', e);
    send(res, 500, { msg: 'fake auth server error' });
  }
}).listen(AUTH_PORT, () => console.log(`fake auth on ${AUTH_URL}`));
