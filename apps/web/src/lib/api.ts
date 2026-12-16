import type { Problem } from '@cloudpulse/shared';
import { config } from './config';
import { supabase } from './supabase';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: Partial<Problem>,
  ) {
    super(problem.detail ?? problem.title ?? `Request failed (${status})`);
  }
  get code() {
    return this.problem.code;
  }
}

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const headers: Record<string, string> = {};
  if (data.session) headers.Authorization = `Bearer ${data.session.access_token}`;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, {
      title: 'Network error',
      detail: 'Could not reach the CloudPulse API. Check your connection.',
    });
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) throw new ApiError(res.status, (json ?? {}) as Partial<Problem>);
  return json as T;
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const first = e.problem.errors?.[0];
    return first ? `${e.message} (${first.path}: ${first.message})` : e.message;
  }
  return e instanceof Error ? e.message : 'Something went wrong.';
}

/** GET that returns the body as text (CSV downloads). Same auth and errors as `api`. */
export async function apiText(path: string): Promise<string> {
  const { data } = await supabase.auth.getSession();
  const headers: Record<string, string> = {};
  if (data.session) headers.Authorization = `Bearer ${data.session.access_token}`;
  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}${path}`, { headers });
  } catch {
    throw new ApiError(0, {
      title: 'Network error',
      detail: 'Could not reach the CloudPulse API.',
    });
  }
  const text = await res.text();
  if (!res.ok) {
    let problem: Partial<Problem> = {};
    try {
      problem = JSON.parse(text) as Partial<Problem>;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, problem);
  }
  return text;
}
