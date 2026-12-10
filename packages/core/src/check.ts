import { checkUrl, domainCovers, type DomainGrant } from './url-policy';

/** Error categories stored in check_results.error_category. Keep in sync with the database comment. */
export const ErrorCategory = {
  none: 0,
  timeout: 1,
  dns: 2,
  tls: 3,
  connect: 4,
  http_status: 5,
  keyword: 6,
  redirect_policy: 7,
  redirect_budget: 8,
  body_too_large: 9,
  internal: 10,
  heartbeat_missed: 11,
  url_policy: 12,
  domain_unverified: 13,
} as const;
export type ErrorCategoryName = keyof typeof ErrorCategory;
export type ErrorCategoryCode = (typeof ErrorCategory)[ErrorCategoryName];

export const ERROR_CATEGORY_LABELS: Record<ErrorCategoryCode, string> = {
  0: 'OK',
  1: 'Timed out',
  2: 'DNS lookup failed',
  3: 'TLS error',
  4: 'Connection failed',
  5: 'Unexpected HTTP status',
  6: 'Keyword check failed',
  7: 'Redirect left the verified domain',
  8: 'Too many redirects',
  9: 'Response too large to inspect',
  10: 'Internal monitoring error',
  11: 'Heartbeat missed',
  12: 'URL not allowed',
  13: 'Domain not verified',
};

export const MAX_REDIRECTS = 2;
export const MAX_BODY_BYTES = 64 * 1024;
export const USER_AGENT = 'CloudPulseBot/0.1 (+uptime check; owner-verified domain)';

export interface HttpCheckTarget {
  url: string;
  method: 'GET' | 'HEAD';
  expectedStatusMin: number;
  expectedStatusMax: number;
  keyword?: string | null;
  keywordMode?: 'present' | 'absent' | null;
  timeoutMs: number;
  latencyThresholdMs?: number | null;
  /** The verified domain that authorizes this monitor (redirects must stay inside it). */
  grant: DomainGrant;
}

export interface CheckOutcome {
  ok: boolean;
  degraded: boolean;
  status_code: number | null;
  response_ms: number | null;
  error_category: ErrorCategoryCode;
  checked_at: string;
}

export interface CheckDeps {
  fetch: typeof fetch;
  now?: () => number;
}

function classifyFetchError(err: unknown, aborted: boolean): ErrorCategoryCode {
  if (aborted) return ErrorCategory.timeout;
  const msg = (err instanceof Error ? `${err.name} ${err.message}` : String(err)).toLowerCase();
  if (msg.includes('abort') || msg.includes('timeout') || msg.includes('timed out'))
    return ErrorCategory.timeout;
  if (
    msg.includes('dns') ||
    msg.includes('enotfound') ||
    msg.includes('name not resolved') ||
    msg.includes('getaddrinfo')
  ) {
    return ErrorCategory.dns;
  }
  if (
    msg.includes('tls') ||
    msg.includes('ssl') ||
    msg.includes('certificate') ||
    msg.includes('handshake')
  ) {
    return ErrorCategory.tls;
  }
  return ErrorCategory.connect;
}

/** Reads at most `limit` bytes of the body. Returns null when the body was larger. */
export async function readCapped(res: Response, limit: number): Promise<string | null> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) return null;
      chunks.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(buf);
}

function discard(res: Response): void {
  res.body?.cancel().catch(() => {});
}

/**
 * Runs one HTTP/keyword check with manual redirect handling, a hard timeout and a capped body read.
 * Never throws: every failure becomes an error category.
 */
export async function runHttpCheck(
  target: HttpCheckTarget,
  deps: CheckDeps,
): Promise<CheckOutcome> {
  const now = deps.now ?? Date.now;
  const started = now();
  const checkedAt = new Date(started).toISOString();
  const result = (
    ok: boolean,
    category: ErrorCategoryCode,
    status: number | null,
    degraded = false,
  ): CheckOutcome => ({
    ok,
    degraded,
    status_code: status,
    response_ms:
      category === ErrorCategory.url_policy || category === ErrorCategory.domain_unverified
        ? null
        : Math.max(0, Math.round(now() - started)),
    error_category: category,
    checked_at: checkedAt,
  });

  const first = checkUrl(target.url);
  if (!first.ok) return result(false, ErrorCategory.url_policy, null);
  if (!domainCovers(target.grant, first.host))
    return result(false, ErrorCategory.domain_unverified, null);

  const controller = new AbortController();
  let aborted = false;
  const timer = setTimeout(() => {
    aborted = true;
    controller.abort();
  }, target.timeoutMs);

  try {
    let url = first.url;
    for (let hop = 0; ; hop++) {
      let res: Response;
      try {
        res = await deps.fetch(url, {
          method: target.method,
          redirect: 'manual',
          signal: controller.signal,
          headers: { 'user-agent': USER_AGENT, accept: '*/*' },
        });
      } catch (err) {
        return result(false, classifyFetchError(err, aborted), null);
      }

      if (res.status >= 300 && res.status < 400 && res.headers.has('location')) {
        discard(res);
        if (hop >= MAX_REDIRECTS) return result(false, ErrorCategory.redirect_budget, res.status);
        let next: URL;
        try {
          next = new URL(res.headers.get('location') ?? '', url);
        } catch {
          return result(false, ErrorCategory.redirect_policy, res.status);
        }
        const checked = checkUrl(next.toString());
        if (!checked.ok || !domainCovers(target.grant, checked.host)) {
          return result(false, ErrorCategory.redirect_policy, res.status);
        }
        url = checked.url;
        continue;
      }

      const status = res.status;
      const statusOk = status >= target.expectedStatusMin && status <= target.expectedStatusMax;
      if (!statusOk) {
        discard(res);
        return result(false, ErrorCategory.http_status, status);
      }

      if (target.keyword && target.method === 'GET') {
        let body: string | null;
        try {
          body = await readCapped(res, MAX_BODY_BYTES);
        } catch (err) {
          return result(false, classifyFetchError(err, aborted), status);
        }
        if (body === null) return result(false, ErrorCategory.body_too_large, status);
        const found = body.includes(target.keyword);
        const wanted = (target.keywordMode ?? 'present') === 'present';
        if (found !== wanted) return result(false, ErrorCategory.keyword, status);
      } else {
        discard(res);
      }

      const elapsed = now() - started;
      const degraded = target.latencyThresholdMs != null && elapsed > target.latencyThresholdMs;
      return result(true, ErrorCategory.none, status, degraded);
    }
  } catch {
    return result(false, ErrorCategory.internal, null);
  } finally {
    clearTimeout(timer);
  }
}

/** A heartbeat monitor is OK when a ping arrived within the last interval plus a grace period. */
export function evaluateHeartbeat(
  lastHeartbeatAt: string | Date | null,
  intervalS: number,
  nowMs: number,
  graceS = 60,
): CheckOutcome {
  const last = lastHeartbeatAt ? new Date(lastHeartbeatAt).getTime() : null;
  const ok = last !== null && nowMs - last <= (intervalS + graceS) * 1000;
  return {
    ok,
    degraded: false,
    status_code: null,
    response_ms: null,
    error_category: ok ? ErrorCategory.none : ErrorCategory.heartbeat_missed,
    checked_at: new Date(nowMs).toISOString(),
  };
}
