// Server-only: which AI provider Tally uses, read from env. Never exposes keys.
import { AiConfigError } from '@/lib/ingest/extract';

export type LlmProvider = 'anthropic' | 'ollama' | 'auto';

export type LlmConfig = {
  provider: LlmProvider;
  ollama: { baseUrl: string; model: string; headers: Record<string, string> };
  /** Longest one extraction can take with this provider (timeouts x attempts, fallback included). */
  worstExtractMs: number;
};

export const OLLAMA_DEFAULT_URL = 'http://127.0.0.1:11434';
/** Scored higher than gpt-oss:20b on the fields that move money (kind 17/19, order_ref 19/19). */
export const OLLAMA_DEFAULT_MODEL = 'gpt-oss:20b';

/** Claude extraction: 20 s timeout, one retry (see newAnthropic in ingest/runtime.ts). Ollama: 120 s, no retry. */
const CLAUDE_EXTRACT_WORST_MS = 40_000;
const OLLAMA_EXTRACT_WORST_MS = 120_000;

type Env = Record<string, string | undefined>;

/** Validates OLLAMA_BASE_URL. Error messages never repeat the raw value (it could hold a secret). */
function ollamaBase(raw: string | undefined): string {
  const value = raw?.trim() || OLLAMA_DEFAULT_URL;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new AiConfigError('OLLAMA_BASE_URL is not a valid http(s) URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new AiConfigError('OLLAMA_BASE_URL must be an http(s) URL');
  if (u.username || u.password) throw new AiConfigError(`OLLAMA_BASE_URL must not contain a username or password (${u.origin})`);
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol === 'http:' && !local) {
    throw new AiConfigError('OLLAMA_BASE_URL must be https:// unless it is localhost, 127.0.0.1 or ::1');
  }
  return value.replace(/\/+$/, '');
}

const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

/** Validates OLLAMA_HEADERS (extra request headers, e.g. a Cloudflare Access service token). Errors never repeat a value. */
function ollamaHeaders(raw: string | undefined): Record<string, string> {
  const text = raw?.trim();
  if (!text) return {};
  const bad = (why: string) => new AiConfigError(`OLLAMA_HEADERS ${why}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw bad('is not valid JSON (expected an object of header names to values)');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw bad('must be a JSON object of header names to values');
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length > 8) throw bad('may have at most 8 headers');
  const out: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (!HEADER_NAME.test(name)) throw bad('has a header name that is not letters, digits and dashes (1-64 characters)');
    if (typeof value !== 'string') throw bad('must have text values only');
    if (value.length > 512) throw bad('has a value longer than 512 characters');
    if (!/^[\x20-\x7e]*$/.test(value)) throw bad('has a value with characters other than printable ASCII (no line breaks)');
    out[name] = value;
  }
  return out;
}

/**
 * TALLY_LLM = ollama | anthropic | auto. Unset with ANTHROPIC_API_KEY: auto (Claude first, local backup) when a
 * local Ollama is plausible (OLLAMA_BASE_URL set explicitly, or not running on Vercel), else anthropic.
 * Unset without a key: ollama. Throws AiConfigError for a bad value (without repeating it).
 */
export function llmConfig(env: Env = process.env): LlmConfig {
  const hasKey = (env.ANTHROPIC_API_KEY ?? '').trim() !== '';
  const raw = (env.TALLY_LLM ?? '').trim().toLowerCase();
  let provider: LlmProvider;
  const localPlausible = (env.OLLAMA_BASE_URL ?? '').trim() !== '' || !env.VERCEL;
  if (raw === '') provider = !hasKey ? 'ollama' : localPlausible ? 'auto' : 'anthropic';
  else if (raw === 'ollama' || raw === 'anthropic' || raw === 'auto') provider = raw;
  else throw new AiConfigError('TALLY_LLM must be "ollama", "anthropic" or "auto"');
  if (provider !== 'ollama' && !hasKey) throw new AiConfigError(`TALLY_LLM=${provider} needs ANTHROPIC_API_KEY`);

  const ollama = { baseUrl: ollamaBase(env.OLLAMA_BASE_URL), model: env.TALLY_OLLAMA_MODEL?.trim() || OLLAMA_DEFAULT_MODEL, headers: ollamaHeaders(env.OLLAMA_HEADERS) };
  const worstExtractMs =
    provider === 'anthropic' ? CLAUDE_EXTRACT_WORST_MS
      : provider === 'ollama' ? OLLAMA_EXTRACT_WORST_MS
        : CLAUDE_EXTRACT_WORST_MS + OLLAMA_EXTRACT_WORST_MS;
  return { provider, ollama, worstExtractMs };
}

/** The cron does not start a user with less than this left: one worst-case email plus 20 s for the writes. */
export function cronMinUserMs(cfg: LlmConfig): number {
  return cfg.worstExtractMs + 20_000;
}
