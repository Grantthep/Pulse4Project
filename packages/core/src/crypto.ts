/**
 * Secret encryption for notification credentials (Discord webhook URLs).
 * AES-256-GCM with a key held only in Worker secrets (CHANNEL_SECRET_KEY, base64 32 bytes).
 * Format: "v1:<iv base64url>:<ciphertext base64url>". The org id is bound as additional data,
 * so a ciphertext copied to another organization's row will not decrypt.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64urlEncode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function importSecretKey(base64Key: string): Promise<CryptoKey> {
  let k = base64Key.trim();
  while (k.endsWith('=')) k = k.slice(0, -1); // no regex: linear on any input
  const raw = b64urlDecode(k);
  if (raw.byteLength !== 32) throw new Error('CHANNEL_SECRET_KEY must be 32 bytes, base64 encoded');
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(
  key: CryptoKey,
  plaintext: string,
  orgId: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(orgId) },
    key,
    enc.encode(plaintext),
  );
  return `v1:${b64urlEncode(iv)}:${b64urlEncode(new Uint8Array(ct))}`;
}

export async function decryptSecret(
  key: CryptoKey,
  ciphertext: string,
  orgId: string,
): Promise<string> {
  const [v, iv, ct] = ciphertext.split(':');
  if (v !== 'v1' || !iv || !ct) throw new Error('Unsupported ciphertext format');
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64urlDecode(iv), additionalData: enc.encode(orgId) },
    key,
    b64urlDecode(ct),
  );
  return dec.decode(pt);
}
