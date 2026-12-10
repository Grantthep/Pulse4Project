import { describe, expect, it } from 'vitest';
import { checkUrl, domainCovers, normalizeDomain } from '../src/url-policy';

describe('checkUrl (SSRF corpus)', () => {
  const blocked: [string, string][] = [
    ['http://127.0.0.1/', 'ip_literal'],
    ['http://127.1/', 'ip_literal'],
    ['http://2130706433/', 'ip_literal'],
    ['http://0x7f000001/', 'ip_literal'],
    ['http://0x7f.0.0.1/', 'ip_literal'],
    ['http://0177.0.0.1/', 'ip_literal'],
    ['http://017700000001/', 'ip_literal'],
    ['http://10.0.0.1/', 'ip_literal'],
    ['http://169.254.169.254/latest/meta-data/', 'ip_literal'],
    ['http://192.168.1.1:8080/', 'ip_literal'],
    ['http://[::1]/', 'ip_literal'],
    ['http://[::ffff:127.0.0.1]/', 'ip_literal'],
    ['http://[fd00::1]/', 'ip_literal'],
    ['http://[fe80::1%25eth0]/', 'invalid_url'],
    ['http://0/', 'ip_literal'],
    ['http://1.1.1.1/', 'ip_literal'],
    ['http://localhost/', 'single_label'],
    ['http://LOCALHOST./', 'single_label'],
    ['http://foo.localhost/', 'blocked_host'],
    ['http://printer.local/', 'blocked_host'],
    ['http://db.internal/', 'blocked_host'],
    ['http://metadata.google.internal/', 'blocked_host'],
    ['http://router.lan/', 'blocked_host'],
    ['http://1.0.0.127.in-addr.arpa/', 'blocked_host'],
    ['http://127.0.0.1.nip.io/', 'blocked_host'],
    ['http://app.10.0.0.1.sslip.io/', 'blocked_host'],
    ['http://something.localtest.me/', 'blocked_host'],
    ['https://cloudpulse-api.someone.workers.dev/', 'blocked_host'],
    ['http://intranet/', 'single_label'],
    ['ftp://example.com/', 'scheme'],
    ['file:///etc/passwd', 'scheme'],
    ['gopher://evil.com:25/', 'scheme'],
    ['javascript:alert(1)', 'scheme'],
    ['https://user:pass@site.com/', 'userinfo'],
    ['https://user@site.com/', 'userinfo'],
    ['https://site.com:22/', 'port'],
    ['https://site.com:25/', 'port'],
    ['https://site.com:6379/', 'port'],
    ['https://site.com:0/', 'port'],
    ['not a url', 'invalid_url'],
    ['', 'invalid_url'],
    ['https://' + 'a'.repeat(2050) + '.com/', 'too_long'],
  ];
  it.each(blocked)('rejects %s (%s)', (url, reason) => {
    const r = checkUrl(url);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe(reason);
  });

  const allowed: [string, string][] = [
    ['https://www.mysite.com/health', 'www.mysite.com'],
    ['http://api.mysite.co.uk:8080/status', 'api.mysite.co.uk'],
    ['https://MySite.com.:8443/', 'mysite.com'],
    ['https://mysite.com:443/', 'mysite.com'],
    ['https://bücher.de/', 'xn--bcher-kva.de'],
  ];
  it.each(allowed)('accepts %s', (url, host) => {
    const r = checkUrl(url);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.host).toBe(host);
  });

  it('drops fragments', () => {
    const r = checkUrl('https://mysite.com/a?b=1#frag');
    expect(r.ok && r.url).toBe('https://mysite.com/a?b=1');
  });
});

describe('domainCovers', () => {
  it('dns_txt covers subdomains with a dot boundary', () => {
    const g = { domain: 'mysite.com', method: 'dns_txt' as const };
    expect(domainCovers(g, 'mysite.com')).toBe(true);
    expect(domainCovers(g, 'a.b.mysite.com')).toBe(true);
    expect(domainCovers(g, 'evilmysite.com')).toBe(false);
    expect(domainCovers(g, 'mysite.com.evil.net')).toBe(false);
  });
  it('http_file covers one exact host', () => {
    const g = { domain: 'www.mysite.com', method: 'http_file' as const };
    expect(domainCovers(g, 'www.mysite.com')).toBe(true);
    expect(domainCovers(g, 'api.www.mysite.com')).toBe(false);
  });
});

describe('normalizeDomain', () => {
  it('normalizes valid domains', () => {
    expect(normalizeDomain('MySite.COM')).toBe('mysite.com');
    expect(normalizeDomain('mysite.com.')).toBe('mysite.com');
  });
  it('rejects URLs, IPs and reserved names', () => {
    for (const bad of [
      'https://mysite.com',
      'mysite.com/x',
      '10.0.0.1',
      'localhost',
      'a.local',
      'user@mysite.com',
      'mysite.com:80',
    ]) {
      expect(normalizeDomain(bad)).toBeNull();
    }
  });
});
