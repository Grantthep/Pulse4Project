import {
  OLLAMA_DEFAULT_MODEL,
  OLLAMA_DEFAULT_URL,
  ollamaModelSchema,
  ollamaUrlSchema,
} from '@cloudpulse/shared';

/** Stored only in this browser. The assistant is off unless the user turns it on. */
export interface AssistantSettings {
  enabled: boolean;
  url: string;
  model: string;
}

const KEY = 'cp-assistant';
export const DEFAULT_ASSISTANT: AssistantSettings = {
  enabled: false,
  url: OLLAMA_DEFAULT_URL,
  model: OLLAMA_DEFAULT_MODEL,
};

export function loadAssistant(): AssistantSettings {
  try {
    const raw = JSON.parse(
      localStorage.getItem(KEY) ?? 'null',
    ) as Partial<AssistantSettings> | null;
    if (!raw) return DEFAULT_ASSISTANT;
    const url = ollamaUrlSchema.safeParse(raw.url);
    const model = ollamaModelSchema.safeParse(raw.model);
    return {
      enabled: raw.enabled === true && url.success && model.success,
      url: url.success ? url.data : OLLAMA_DEFAULT_URL,
      model: model.success ? model.data : OLLAMA_DEFAULT_MODEL,
    };
  } catch {
    return DEFAULT_ASSISTANT;
  }
}

export function saveAssistant(s: AssistantSettings) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export class AssistantError extends Error {}

/**
 * Sends an already-redacted prompt to the local Ollama server. The URL is re-validated as loopback
 * on every call, so a tampered localStorage value cannot send data elsewhere.
 */
export async function askLocalModel(
  s: AssistantSettings,
  input: { system: string; prompt: string },
  signal?: AbortSignal,
): Promise<string> {
  const url = ollamaUrlSchema.parse(s.url);
  const model = ollamaModelSchema.parse(s.model);
  let res: Response;
  try {
    res = await fetch(`${url}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, system: input.system, prompt: input.prompt, stream: false }),
      signal: signal ?? AbortSignal.timeout(120_000),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw new AssistantError(
      'Could not reach Ollama. Is it running, and does OLLAMA_ORIGINS include this site? See docs/AI_ASSISTANT.md.',
    );
  }
  if (!res.ok) {
    throw new AssistantError(
      res.status === 404
        ? `Model "${model}" is not installed. Run: ollama pull ${model}`
        : `Ollama answered ${res.status}.`,
    );
  }
  const json = (await res.json()) as { response?: unknown };
  if (typeof json.response !== 'string') throw new AssistantError('Unexpected answer from Ollama.');
  return json.response.trim();
}
