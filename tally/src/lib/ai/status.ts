// Server-only: the one-line "which AI is active" shown in Settings. No secrets.
import type { LlmConfig } from './config';
import type { ClaudePause } from './fallback';

export type StatusDeps = {
  /** The stored Claude pause (expired or not). */
  pause: () => Promise<ClaudePause | null>;
  now: Date;
  /** Whether the local Ollama answers. */
  localUp: () => Promise<boolean>;
};

/** HH:MM in IST. */
function istTime(iso: string): string {
  return new Date(Date.parse(iso) + 5.5 * 3600_000).toISOString().slice(11, 16);
}

export async function aiStatusLine(cfg: LlmConfig, deps: StatusDeps): Promise<string> {
  if (cfg.provider === 'anthropic') return 'AI: Claude';
  const up = () => deps.localUp().catch(() => false);
  if (cfg.provider === 'ollama') return (await up()) ? `AI: Local (${cfg.ollama.model})` : `AI: Local (${cfg.ollama.model}) — not running`;
  let p: ClaudePause | null = null;
  try {
    p = await deps.pause();
  } catch {
    p = null;
  }
  const localUp = await up();
  if (p && Date.parse(p.until) > deps.now.getTime()) {
    // Never claim the local AI is working when it does not answer.
    return localUp ? `AI: Local — Claude paused until ${istTime(p.until)}` : `AI: Claude paused until ${istTime(p.until)} — local AI not running`;
  }
  return localUp ? 'AI: Claude (local backup ready)' : 'AI: Claude (local backup not running)';
}

export const REFUSED_LINE = "Your PC's AI refused the request — check the tunnel's Host header and Access token";

/** up: answers GET /api/tags within 4 s. refused: reachable but answered 401/403. down: anything else (a redirect is not up). */
export async function ollamaState(baseUrl: string, headers: Record<string, string> = {}, doFetch: typeof fetch = fetch, timeoutMs = 4000): Promise<'up' | 'refused' | 'down'> {
  try {
    const res = await doFetch(`${baseUrl}/api/tags`, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) return 'up';
    return res.status === 401 || res.status === 403 ? 'refused' : 'down';
  } catch {
    return 'down';
  }
}

/** True when Ollama answers GET /api/tags within 4 s (a redirect is not up). */
export async function ollamaUp(baseUrl: string, headers: Record<string, string> = {}, doFetch: typeof fetch = fetch, timeoutMs = 4000): Promise<boolean> {
  return (await ollamaState(baseUrl, headers, doFetch, timeoutMs)) === 'up';
}
