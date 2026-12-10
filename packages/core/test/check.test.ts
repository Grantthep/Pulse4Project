import { describe, expect, it, vi } from 'vitest';
import { ErrorCategory, evaluateHeartbeat, runHttpCheck, type HttpCheckTarget } from '../src/check';
import { verifyDnsTxt, verifyHttpFile } from '../src/verify';

const grant = { domain: 'mysite.com', method: 'dns_txt' as const };
const base: HttpCheckTarget = {
  url: 'https://www.mysite.com/health',
  method: 'GET',
  expectedStatusMin: 200,
  expectedStatusMax: 399,
  timeoutMs: 1000,
  grant,
};

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;
function fakeFetch(handler: Handler) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}
const redirect = (to: string, status = 302) =>
  new Response(null, { status, headers: { location: to } });

describe('runHttpCheck', () => {
  it('passes on an expected status and never follows redirects automatically', async () => {
    const f = fakeFetch(() => new Response('ok', { status: 200 }));
    const r = await runHttpCheck(base, { fetch: f });
    expect(r).toMatchObject({ ok: true, status_code: 200, error_category: 0 });
    expect((f.mock.calls[0]![1] as RequestInit).redirect).toBe('manual');
  });

  it('fails on an unexpected status', async () => {
    const r = await runHttpCheck(base, {
      fetch: fakeFetch(() => new Response('', { status: 503 })),
    });
    expect(r).toMatchObject({
      ok: false,
      status_code: 503,
      error_category: ErrorCategory.http_status,
    });
  });

  it('follows up to two redirects inside the verified domain', async () => {
    const f = fakeFetch((url) => {
      if (url === 'https://www.mysite.com/health') return redirect('/health2');
      if (url === 'https://www.mysite.com/health2')
        return redirect('https://api.mysite.com/ok', 301);
      return new Response('fine');
    });
    const r = await runHttpCheck(base, { fetch: f });
    expect(r.ok).toBe(true);
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('stops after the redirect budget', async () => {
    const f = fakeFetch((url) => redirect(url + 'x'));
    const r = await runHttpCheck(base, { fetch: f });
    expect(r.error_category).toBe(ErrorCategory.redirect_budget);
    expect(f).toHaveBeenCalledTimes(3);
  });

  it.each([
    'http://169.254.169.254/latest/meta-data/',
    'https://evil.com/',
    'http://localhost:8080/',
    'https://mysite.com.evil.net/',
    'file:///etc/passwd',
  ])('blocks a redirect to %s', async (to) => {
    const f = fakeFetch(() => redirect(to));
    const r = await runHttpCheck(base, { fetch: f });
    expect(r.error_category).toBe(ErrorCategory.redirect_policy);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('refuses a target outside the verified domain without fetching', async () => {
    const f = fakeFetch(() => new Response('x'));
    const r = await runHttpCheck({ ...base, url: 'https://other.com/' }, { fetch: f });
    expect(r.error_category).toBe(ErrorCategory.domain_unverified);
    expect(f).not.toHaveBeenCalled();
  });

  it('refuses a URL that fails the policy without fetching', async () => {
    const f = fakeFetch(() => new Response('x'));
    const r = await runHttpCheck({ ...base, url: 'http://127.0.0.1/' }, { fetch: f });
    expect(r.error_category).toBe(ErrorCategory.url_policy);
    expect(f).not.toHaveBeenCalled();
  });

  it('times out', async () => {
    const f = fakeFetch(
      (_url, init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    const r = await runHttpCheck({ ...base, timeoutMs: 20 }, { fetch: f });
    expect(r.error_category).toBe(ErrorCategory.timeout);
  });

  it.each([
    [new TypeError('DNS lookup failed'), ErrorCategory.dns],
    [new Error('TLS handshake failed: certificate expired'), ErrorCategory.tls],
    [new TypeError('Network connection lost.'), ErrorCategory.connect],
  ])('classifies %s', async (err, cat) => {
    const r = await runHttpCheck(base, { fetch: fakeFetch(() => Promise.reject(err)) });
    expect(r.error_category).toBe(cat);
  });

  it('checks keywords present and absent', async () => {
    const f = fakeFetch(() => new Response('<html>status: all good</html>'));
    expect(
      (await runHttpCheck({ ...base, keyword: 'all good', keywordMode: 'present' }, { fetch: f }))
        .ok,
    ).toBe(true);
    expect(
      (await runHttpCheck({ ...base, keyword: 'error', keywordMode: 'present' }, { fetch: f }))
        .error_category,
    ).toBe(ErrorCategory.keyword);
    expect(
      (await runHttpCheck({ ...base, keyword: 'error', keywordMode: 'absent' }, { fetch: f })).ok,
    ).toBe(true);
  });

  it('refuses to scan bodies over 64 KiB', async () => {
    const big = 'a'.repeat(70 * 1024);
    const r = await runHttpCheck(
      { ...base, keyword: 'zzz' },
      { fetch: fakeFetch(() => new Response(big)) },
    );
    expect(r.error_category).toBe(ErrorCategory.body_too_large);
  });

  it('marks slow but successful responses degraded', async () => {
    let t = 0;
    const r = await runHttpCheck(
      { ...base, latencyThresholdMs: 500 },
      {
        fetch: fakeFetch(() => {
          t += 900;
          return new Response('ok');
        }),
        now: () => t,
      },
    );
    expect(r).toMatchObject({ ok: true, degraded: true, response_ms: 900 });
  });
});

describe('evaluateHeartbeat', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  it('is ok within interval + grace', () => {
    expect(evaluateHeartbeat('2026-12-10T11:55:30Z', 300, now).ok).toBe(true);
  });
  it('is missed when late or never pinged', () => {
    expect(evaluateHeartbeat('2026-12-10T11:53:00Z', 300, now).error_category).toBe(
      ErrorCategory.heartbeat_missed,
    );
    expect(evaluateHeartbeat(null, 300, now).ok).toBe(false);
  });
});

describe('domain verification', () => {
  const token = 'cp-verify=0123456789abcdef0123456789abcdef'; // gitleaks:allow (test fixture)
  it('accepts a matching TXT record', async () => {
    const f = fakeFetch((url) => {
      expect(url).toContain('name=_cloudpulse-challenge.mysite.com');
      return Response.json({
        Status: 0,
        Answer: [
          { type: 16, data: `"${token}"` },
          { type: 16, data: '"v=spf1 -all"' },
        ],
      });
    });
    expect(await verifyDnsTxt('mysite.com', token, f)).toEqual({ ok: true });
  });
  it('rejects a missing or wrong TXT record', async () => {
    expect(
      (
        await verifyDnsTxt(
          'mysite.com',
          token,
          fakeFetch(() => Response.json({ Status: 3 })),
        )
      ).ok,
    ).toBe(false);
    const wrong = await verifyDnsTxt(
      'mysite.com',
      token,
      fakeFetch(() => Response.json({ Answer: [{ type: 16, data: '"cp-verify=nope"' }] })),
    );
    expect(wrong.error).toMatch(/does not match/);
  });
  it('verifies the HTTP file without following redirects', async () => {
    const f = fakeFetch((url, init) => {
      expect(url).toBe('https://www.mysite.com/.well-known/cloudpulse-verification.txt');
      expect(init?.redirect).toBe('manual');
      return new Response(token + '\n');
    });
    expect(await verifyHttpFile('www.mysite.com', token, f)).toEqual({ ok: true });
    expect(
      (
        await verifyHttpFile(
          'www.mysite.com',
          token,
          fakeFetch(() => redirect('https://evil.com/')),
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await verifyHttpFile(
          '127.0.0.1',
          token,
          fakeFetch(() => new Response(token)),
        )
      ).ok,
    ).toBe(false);
  });
});
