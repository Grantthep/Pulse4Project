/**
 * Outbound URL policy (SSRF guard). Applied by the API when a monitor is saved and again by the
 * monitor worker before every request and every redirect hop.
 *
 * Cloudflare Workers resolve DNS inside fetch(), so the resolved IP cannot be inspected. The policy
 * therefore (1) refuses every IP literal and internal-looking name, (2) limits ports, and (3) relies on
 * domain-ownership verification so a user can only point checks at DNS names they control.
 */

export const ALLOWED_PORTS = new Set(['', '80', '443', '8080', '8443']);

const BLOCKED_SUFFIXES = [
  'localhost',
  'local',
  'localdomain',
  'internal',
  'intranet',
  'lan',
  'home',
  'corp',
  'private',
  'arpa',
  'test',
  'invalid',
  'example',
  'onion',
  'workers.dev',
  'cloudpulse.invalid',
];

/** Wildcard DNS services that map a name to an embedded IP address (e.g. 127.0.0.1.nip.io). */
const IP_ECHO_SUFFIXES = ['nip.io', 'sslip.io', 'xip.io', 'localtest.me', 'lvh.me', 'traefik.me'];

export type UrlPolicyReason =
  | 'invalid_url'
  | 'scheme'
  | 'userinfo'
  | 'ip_literal'
  | 'single_label'
  | 'blocked_host'
  | 'port'
  | 'too_long';

export type UrlPolicyResult =
  { ok: true; url: string; host: string } | { ok: false; reason: UrlPolicyReason; message: string };

const MESSAGES: Record<UrlPolicyReason, string> = {
  invalid_url: 'Enter a valid http:// or https:// URL.',
  scheme: 'Only http:// and https:// URLs can be monitored.',
  userinfo: 'URLs with a username or password are not allowed.',
  ip_literal: 'IP addresses are not allowed. Use a domain name you have verified.',
  single_label: 'Use a fully qualified domain name.',
  blocked_host: 'This host name is reserved or internal and cannot be monitored.',
  port: 'Only ports 80, 443, 8080 and 8443 are allowed.',
  too_long: 'The URL is too long (2048 characters max).',
};

function fail(reason: UrlPolicyReason): UrlPolicyResult {
  return { ok: false, reason, message: MESSAGES[reason] };
}

/** True when the host (as normalized by the WHATWG URL parser) is an IPv4 or IPv6 literal. */
export function isIpLiteral(host: string): boolean {
  if (host.startsWith('[') || host.includes(':')) return true;
  // The WHATWG parser rewrites decimal, octal and hex IPv4 forms (0x7f.1, 2130706433, 0177.0.0.1)
  // to dotted decimal for http(s) URLs; anything whose last label is numeric is IP-like.
  const labels = host.split('.');
  const last = labels[labels.length - 1] ?? '';
  return /^(0x[0-9a-f]*|\d+)$/i.test(last);
}

export function isBlockedHost(host: string): boolean {
  const h = host.toLowerCase();
  const matches = (s: string) => h === s || h.endsWith('.' + s);
  return BLOCKED_SUFFIXES.some(matches) || IP_ECHO_SUFFIXES.some(matches);
}

/** Validates and normalizes a monitor URL. Returns the canonical URL and lower-case host. */
export function checkUrl(input: string): UrlPolicyResult {
  if (typeof input !== 'string' || input.trim() === '') return fail('invalid_url');
  if (input.length > 2048) return fail('too_long');
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return fail('invalid_url');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return fail('scheme');
  if (u.username !== '' || u.password !== '') return fail('userinfo');
  let host = u.hostname.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host === '') return fail('invalid_url');
  if (isIpLiteral(host)) return fail('ip_literal');
  if (!host.includes('.')) return fail('single_label');
  if (isBlockedHost(host)) return fail('blocked_host');
  if (!/^[a-z0-9.-]+$/.test(host) || host.length > 253) return fail('invalid_url');
  if (
    host.split('.').some((l) => l === '' || l.length > 63 || l.startsWith('-') || l.endsWith('-'))
  ) {
    return fail('invalid_url');
  }
  if (!ALLOWED_PORTS.has(u.port)) return fail('port');
  u.hostname = host;
  u.hash = '';
  return { ok: true, url: u.toString(), host };
}

export type DomainMethod = 'dns_txt' | 'http_file';

export interface DomainGrant {
  domain: string;
  method: DomainMethod;
}

/** Mirrors private.domain_covers in the database. */
export function domainCovers(grant: DomainGrant, host: string): boolean {
  const h = host.toLowerCase();
  const d = grant.domain.toLowerCase();
  return h === d || (grant.method === 'dns_txt' && h.endsWith('.' + d));
}

/** Validates a domain the user wants to verify. Returns the normalized domain or null. */
export function normalizeDomain(input: string): string | null {
  const checked = checkUrl(`https://${input.trim().replace(/\.$/, '')}/`);
  if (!checked.ok) return null;
  if (input.includes('/') || input.includes(':') || input.includes('@')) return null;
  return checked.host;
}
