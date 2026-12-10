import { readCapped } from './check';
import { checkUrl } from './url-policy';

export const DNS_CHALLENGE_PREFIX = '_cloudpulse-challenge';
export const HTTP_CHALLENGE_PATH = '/.well-known/cloudpulse-verification.txt';
export const DOH_ENDPOINT = 'https://cloudflare-dns.com/dns-query';

export interface VerifyResult {
  ok: boolean;
  error?: string;
}

interface DohAnswer {
  type: number;
  data: string;
}

/** Looks up TXT records over DNS-over-HTTPS (JSON API) and checks that one equals the token. */
export async function verifyDnsTxt(
  domain: string,
  token: string,
  f: typeof fetch,
): Promise<VerifyResult> {
  const name = `${DNS_CHALLENGE_PREFIX}.${domain}`;
  let res: Response;
  try {
    res = await f(`${DOH_ENDPOINT}?name=${encodeURIComponent(name)}&type=TXT`, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return { ok: false, error: 'DNS lookup failed. Try again in a minute.' };
  }
  if (!res.ok) return { ok: false, error: `DNS lookup failed (HTTP ${res.status}).` };
  let body: { Status?: number; Answer?: DohAnswer[] };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    return { ok: false, error: 'DNS lookup returned an unreadable answer.' };
  }
  const values = (body.Answer ?? [])
    .filter((a) => a.type === 16)
    // TXT data comes back quoted and may be split into several quoted strings.
    .map((a) => a.data.replace(/"\s*"/g, '').replace(/^"|"$/g, '').trim());
  if (values.includes(token)) return { ok: true };
  if (values.length === 0) return { ok: false, error: `No TXT record found at ${name}.` };
  return { ok: false, error: `A TXT record exists at ${name} but it does not match the token.` };
}

/** Fetches https://<host>/.well-known/cloudpulse-verification.txt (no redirects, 1 KiB max). */
export async function verifyHttpFile(
  host: string,
  token: string,
  f: typeof fetch,
): Promise<VerifyResult> {
  const checked = checkUrl(`https://${host}${HTTP_CHALLENGE_PATH}`);
  if (!checked.ok) return { ok: false, error: checked.message };
  let res: Response;
  try {
    res = await f(checked.url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  } catch {
    return { ok: false, error: `Could not reach https://${host}.` };
  }
  if (res.status !== 200) {
    res.body?.cancel().catch(() => {});
    return {
      ok: false,
      error: `Expected HTTP 200 from ${HTTP_CHALLENGE_PATH}, got ${res.status}.`,
    };
  }
  let text: string | null;
  try {
    text = await readCapped(res, 1024);
  } catch {
    return { ok: false, error: `Could not read the verification file.` };
  }
  return text !== null && text.trim() === token
    ? { ok: true }
    : { ok: false, error: 'The verification file does not contain the token.' };
}
