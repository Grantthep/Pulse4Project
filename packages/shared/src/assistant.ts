/**
 * Optional local AI assistant (Ollama on the user's own machine). Off by default.
 *
 * Privacy model (docs/SECURITY.md §9): the browser talks to Ollama on loopback only; nothing goes
 * to CloudPulse servers or any third party. The prompt is built from an allow-list of incident
 * fields, and every free-text value is passed through `redact` first, so URLs, hosts, query strings,
 * IP addresses, emails, header values and tokens never reach the model. Tested in shared tests.
 */
import { z } from 'zod';

export const OLLAMA_DEFAULT_URL = 'http://localhost:11434';
export const OLLAMA_DEFAULT_MODEL = 'llama3.2:3b';

/** Loopback only, Ollama's default port (the web app's CSP allows exactly these origins). */
export const ollamaUrlSchema = z
  .string()
  .trim()
  .regex(
    /^http:\/\/(localhost|127\.0\.0\.1):11434\/?$/,
    'Use http://localhost:11434 or http://127.0.0.1:11434',
  )
  .transform((s) => s.replace(/\/$/, ''));

export const ollamaModelSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9._:/-]{0,79}$/i, 'Model name like llama3.2:3b');

const RULES: [RegExp, string][] = [
  // Header-style secrets: "Authorization: Bearer x", "cookie=...", "x-api-key: ..."
  [
    /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[-_]?key|access[-_]?token|token|secret|password|passwd)\b\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;]+(\s+[^\s,;]+)?)/gi,
    '$1: [redacted]',
  ],
  [/\bbearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [token]'],
  // Any URL with a scheme (covers webhook URLs, query strings and fragments).
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"')\]]+/gi, '[url]'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]'],
  // JWTs and CloudPulse tokens.
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[token]'],
  [/\bcp[ak]_[A-Za-z0-9]+_[A-Za-z0-9_-]+/g, '[token]'],
  // IPv4 and IPv6.
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[ip]'],
  [/\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{0,4}\b/gi, '[ip]'],
  // Bare hostnames like api.example.com (two or more labels with a letter TLD), with optional path.
  [/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d+)?(?:\/[^\s]*)?/gi, '[host]'],
  // A query string left on its own, e.g. "/health?key=1".
  [/\?[^\s]*=[^\s]*/g, '[query]'],
  // Long opaque strings (hex, base64, keys) of 24+ characters.
  [/\b[A-Za-z0-9+/_-]{24,}={0,2}/g, '[token]'],
];

/** Removes anything that could identify infrastructure or grant access. Idempotent. */
export function redact(text: string): string {
  let s = text;
  for (const [re, rep] of RULES) s = s.replace(re, rep);
  return s;
}

export interface AssistantIncidentContext {
  title: string;
  monitor_name: string | null;
  severity: string;
  status: string;
  cause: string | null;
  started_at: string;
  resolved_at: string | null;
  events: { kind: string; body: string | null; created_at: string }[];
}

const MAX_EVENTS = 30;
const MAX_BODY = 500;

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/**
 * Builds the system and user prompt from an allow-list of fields. Actor emails, assignees, URLs,
 * monitor settings and ids are not inputs at all; free text is redacted.
 */
export function buildIncidentPrompt(ctx: AssistantIncidentContext): {
  system: string;
  prompt: string;
} {
  const r = (s: string | null) => (s ? redact(clip(s, MAX_BODY)) : 'none');
  const events = ctx.events
    .slice(-MAX_EVENTS)
    .map((e) => `- ${e.created_at} ${e.kind}${e.body ? `: ${r(e.body)}` : ''}`)
    .join('\n');
  const system =
    'You help an on-call engineer understand an uptime incident. Be brief and practical. ' +
    'Answer in three short sections: "What happened", "Likely causes", "Next checks". ' +
    'Do not invent facts that are not in the incident; say when something is unknown. ' +
    'Placeholders like [host] or [url] are redacted values.';
  const prompt = [
    `Incident: ${r(ctx.title)}`,
    `Monitor: ${r(ctx.monitor_name)}`,
    `Severity: ${ctx.severity}`,
    `Status: ${ctx.status}`,
    `Detected cause: ${r(ctx.cause)}`,
    `Started: ${ctx.started_at}`,
    `Resolved: ${ctx.resolved_at ?? 'not yet'}`,
    'Timeline:',
    events || '- none',
  ].join('\n');
  return { system, prompt };
}
