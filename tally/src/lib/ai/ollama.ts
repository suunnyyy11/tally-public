// Server-only: the local Ollama provider (POST /api/chat, no SDK). Same prompts and guards as the Claude path.
import { z } from 'zod';
import {
  AiConfigError, EXTRACT_SYSTEM_PROMPT, ExtractionSchema, extractUserMessage, type Extraction, type Extractor,
} from '@/lib/ingest/extract';
import {
  checkRecapText, factsOf, logFallback, RECAP_SYSTEM_PROMPT, templateWriter, type FallbackReason, type RecapWriter,
} from '@/lib/recap/writer';

/** Local models are slow on first load; no retries (a failed email is retried on the next run anyway). */
export const OLLAMA_TIMEOUT_MS = { extract: 120_000, recap: 120_000 } as const;

const TUNNEL_TIMEOUT_MS = 95_000;
function isLocal(baseUrl: string): boolean {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname);
  } catch {
    return true;
  }
}

export type OllamaConfig = { baseUrl: string; model: string; headers?: Record<string, string> };
export type OllamaDeps = { fetch?: typeof fetch };

/** The extraction schema as JSON Schema, for Ollama structured outputs. */
const EXTRACTION_JSON_SCHEMA = (() => {
  const s = z.toJSONSchema(ExtractionSchema) as Record<string, unknown>;
  delete s.$schema;
  return s;
})();

/** Thrown for transient trouble; the message prefix matches the Claude path's retryable throw. */
function transient(detail: string, cause?: unknown): Error {
  return new Error(`Extraction request failed: Ollama ${detail}`, cause === undefined ? undefined : { cause });
}

/** Configured extra headers (e.g. Cloudflare Access) plus our content-type, which they cannot replace. */
function requestHeaders(cfg: OllamaConfig): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(cfg.headers ?? {})) if (k.toLowerCase() !== 'content-type') out[k] = v;
  out['content-type'] = 'application/json';
  return out;
}

type ChatOpts = { system: string; user: string; format?: unknown; timeoutMs: number };

/**
 * One non-streaming chat call. Returns the message text and why generation stopped.
 * Connection refused, timeouts and 5xx throw the transient error; 4xx throw AiConfigError.
 */
async function chat(cfg: OllamaConfig, deps: OllamaDeps, opts: ChatOpts): Promise<{ content: string; doneReason: string | null } | null> {
  const doFetch = deps.fetch ?? fetch;
  const body: Record<string, unknown> = {
    model: cfg.model,
    stream: false,
    messages: [
      { role: 'system', content: opts.system },
      { role: 'user', content: opts.user },
    ],
    // Ollama's default context (2-4k tokens) can silently cut a long email plus the system prompt.
    options: { temperature: 0, num_ctx: 8192 },
  };
  if (opts.format !== undefined) body.format = opts.format;
  // gpt-oss always reasons; keep it short. Other models are not sent the field.
  if (cfg.model.startsWith('gpt-oss')) body.think = 'low';

  // Cloudflare closes a tunnelled request at 100 s, so wait less than that when the address is not local.
  const timeoutMs = isLocal(cfg.baseUrl) ? opts.timeoutMs : Math.min(opts.timeoutMs, TUNNEL_TIMEOUT_MS);
  let res: Response;
  try {
    res = await doFetch(`${cfg.baseUrl}/api/chat`, {
      method: 'POST',
      headers: requestHeaders(cfg),
      redirect: 'manual',
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (name === 'TimeoutError' || name === 'AbortError') throw transient(`timed out after ${Math.round(timeoutMs / 1000)} s`, e);
    throw transient(`is not reachable at ${originOf(cfg.baseUrl)} (is it running?)`, e);
  }
  if (res.status === 404) throw new AiConfigError(`Ollama model ${cfg.model} not found — run: ollama pull ${cfg.model}`);
  if (res.status >= 300 && res.status < 400) throw transient(`sent a redirect (${res.status}), which is not followed`);
  if (res.status >= 500) throw transient(`server error (${res.status})`);
  if (res.status >= 400) {
    throw new AiConfigError(`Ollama rejected the request (${res.status})`);
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return null; // a garbled reply: the email fails like any unreadable model output
  }
  const msg = (json as { message?: { content?: unknown } })?.message;
  const content = typeof msg?.content === 'string' ? msg.content : '';
  const doneReason = (json as { done_reason?: unknown })?.done_reason;
  return { content, doneReason: typeof doneReason === 'string' ? doneReason : null };
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'the configured address';
  }
}

/** Model text -> JSON value, tolerating a ```json fence. */
function parseJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

export function ollamaExtractor(cfg: OllamaConfig, deps: OllamaDeps = {}): Extractor {
  let last: string | null = null;
  return {
    lastModel: () => last,
    async extract(email, body, categoryNames): Promise<Extraction | null> {
      // The model asked, recorded even when its answer turns out unusable (M5).
      last = cfg.model;
      const reply = await chat(cfg, deps, {
        system: EXTRACT_SYSTEM_PROMPT,
        user: extractUserMessage(email, body, categoryNames),
        format: EXTRACTION_JSON_SCHEMA,
        timeoutMs: OLLAMA_TIMEOUT_MS.extract,
      });
      if (!reply) return null;
      // Truncated or unparseable output fails the email, exactly like a Claude parse failure.
      if (reply.doneReason === 'length') return null;
      const parsed = ExtractionSchema.safeParse(parseJson(reply.content));
      return parsed.success ? parsed.data : null;
    },
  };
}

export function ollamaRecapWriter(
  cfg: OllamaConfig,
  deps: OllamaDeps & { onFallback?: (reason: FallbackReason, detail?: string) => void } = {},
): RecapWriter {
  const onFallback = deps.onFallback ?? logFallback;
  let last: string | null = null;
  return {
    lastModel: () => last,
    async write(data, today) {
      last = null;
      if (data.totalPaise === 0 && data.txCount === 0) return templateWriter.write(data, today);
      const fallback = (reason: FallbackReason, detail?: string) => {
        try {
          onFallback(reason, detail);
        } catch {
          // a failing logger must never break the recap
        }
        return templateWriter.write(data, today);
      };
      try {
        const reply = await chat(cfg, deps, {
          system: RECAP_SYSTEM_PROMPT,
          user: JSON.stringify(factsOf(data, today)),
          timeoutMs: OLLAMA_TIMEOUT_MS.recap,
        });
        if (!reply) return fallback('error', 'unreadable reply');
        if (reply.doneReason === 'length') return fallback('max_tokens');
        const checked = checkRecapText(reply.content, data);
        if (!checked.ok) return fallback(checked.reason);
        last = cfg.model;
        return checked.text;
      } catch (e) {
        return fallback('error', e instanceof Error ? e.message : undefined);
      }
    },
  };
}
