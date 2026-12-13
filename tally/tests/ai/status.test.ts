import { describe, expect, it } from 'vitest';
import { aiStatusLine, ollamaState, ollamaUp, REFUSED_LINE } from '../../src/lib/ai/status';
import { llmConfig } from '../../src/lib/ai/config';
import type { ClaudePause } from '../../src/lib/ai/fallback';

const NOW = new Date('2026-12-10T10:00:00.000Z');
const pause = (until: string): ClaudePause => ({ reason: 'credit', since: '2026-12-10T09:00:00.000Z', until });

describe('aiStatusLine', () => {
  it('anthropic only', async () => {
    expect(await aiStatusLine(llmConfig({ TALLY_LLM: 'anthropic', ANTHROPIC_API_KEY: 'k' }), { pause: async () => null, now: NOW, localUp: async () => true })).toBe('AI: Claude');
  });
  it('ollama only names the model', async () => {
    expect(await aiStatusLine(llmConfig({}), { pause: async () => null, now: NOW, localUp: async () => true })).toBe('AI: Local (gpt-oss:20b)');
  });
  it('ollama only, not running: does not claim Local is working', async () => {
    expect(await aiStatusLine(llmConfig({}), { pause: async () => null, now: NOW, localUp: async () => false })).toBe('AI: Local (gpt-oss:20b) — not running');
  });
  it('auto, paused, local not running: does not claim Local', async () => {
    expect(await aiStatusLine(llmConfig({ ANTHROPIC_API_KEY: 'k' }), { pause: async () => pause('2026-12-10T16:10:00.000Z'), now: NOW, localUp: async () => false }))
      .toBe('AI: Claude paused until 21:40 — local AI not running');
  });
  it('auto, Claude active, local ready', async () => {
    expect(await aiStatusLine(llmConfig({ ANTHROPIC_API_KEY: 'k' }), { pause: async () => null, now: NOW, localUp: async () => true })).toBe('AI: Claude (local backup ready)');
  });
  it('auto, Claude active, local not running', async () => {
    expect(await aiStatusLine(llmConfig({ ANTHROPIC_API_KEY: 'k' }), { pause: async () => null, now: NOW, localUp: async () => false })).toBe('AI: Claude (local backup not running)');
  });
  it('auto, paused: shows the IST time it resumes', async () => {
    // 16:10 UTC = 21:40 IST
    expect(await aiStatusLine(llmConfig({ ANTHROPIC_API_KEY: 'k' }), { pause: async () => pause('2026-12-10T16:10:00.000Z'), now: NOW, localUp: async () => true }))
      .toBe('AI: Local — Claude paused until 21:40');
  });
  it('auto, expired pause counts as active Claude', async () => {
    expect(await aiStatusLine(llmConfig({ ANTHROPIC_API_KEY: 'k' }), { pause: async () => pause('2026-12-10T09:59:00.000Z'), now: NOW, localUp: async () => true }))
      .toBe('AI: Claude (local backup ready)');
  });
  it('a failing pause read does not break the page', async () => {
    expect(await aiStatusLine(llmConfig({ ANTHROPIC_API_KEY: 'k' }), { pause: async () => { throw new Error('db'); }, now: NOW, localUp: async () => true }))
      .toBe('AI: Claude (local backup ready)');
  });
});

describe('ollamaUp', () => {
  it('GETs /api/tags with the configured headers', async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const f = (async (url: string, init?: RequestInit) => { seen.push({ url, init }); return new Response('{}', { status: 200 }); }) as unknown as typeof fetch;
    expect(await ollamaUp('https://o.example.net', { 'CF-Access-Client-Id': 'id-1', 'CF-Access-Client-Secret': 'sec-1' }, f)).toBe(true);
    expect(seen[0].url).toBe('https://o.example.net/api/tags');
    expect(seen[0].init?.headers).toEqual({ 'CF-Access-Client-Id': 'id-1', 'CF-Access-Client-Secret': 'sec-1' });
  });
  it('false on a non-ok reply or a thrown fetch', async () => {
    expect(await ollamaUp('https://o', {}, (async () => new Response('', { status: 403 })) as unknown as typeof fetch)).toBe(false);
    expect(await ollamaUp('https://o', {}, (async () => { throw new Error('x'); }) as unknown as typeof fetch)).toBe(false);
  });
  it('status lines never contain a header value', async () => {
    const cfg = llmConfig({ OLLAMA_HEADERS: '{"X-Tok":"sec-1"}' });
    for (const up of [true, false]) expect(await aiStatusLine(cfg, { pause: async () => null, now: NOW, localUp: async () => up })).not.toMatch(/sec-1/);
  });
});

describe('ollamaUp: timeout and redirects', () => {
  const abortable = (delayMs: number) => ((_u: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const t = setTimeout(() => resolve(new Response('{}', { status: 200 })), delayMs);
    init?.signal?.addEventListener('abort', () => { clearTimeout(t); reject(init.signal!.reason); });
  })) as unknown as typeof fetch;
  it('waits longer than 1 s by default (4 s)', async () => {
    expect(await ollamaUp('https://o', {}, abortable(1500))).toBe(true);
  });
  it('the timeout is a parameter and aborts the request', async () => {
    expect(await ollamaUp('https://o', {}, abortable(500), 50)).toBe(false);
  });
  it('sends redirect: manual and counts a 302 as not up', async () => {
    let seen: RequestInit | undefined;
    const f = (async (_u: string, init?: RequestInit) => { seen = init; return new Response('', { status: 302, headers: { location: 'https://x' } }); }) as unknown as typeof fetch;
    expect(await ollamaUp('https://o', {}, f)).toBe(false);
    expect(seen?.redirect).toBe('manual');
  });
});


describe('ollamaState', () => {
  const f = (status: number) => (async () => new Response('{}', { status })) as unknown as typeof fetch;
  it('200 is up', async () => expect(await ollamaState('https://o.example.com', {}, f(200))).toBe('up'));
  it.each([401, 403])('%i is reachable but refused', async (c) => {
    expect(await ollamaState('https://o.example.com', {}, f(c))).toBe('refused');
    expect(await ollamaUp('https://o.example.com', {}, f(c))).toBe(false);
  });
  it('500, redirect and network failure are down', async () => {
    expect(await ollamaState('https://o.example.com', {}, f(500))).toBe('down');
    expect(await ollamaState('https://o.example.com', {}, f(302))).toBe('down');
    expect(await ollamaState('https://o.example.com', {}, (async () => { throw new Error('x'); }) as unknown as typeof fetch)).toBe('down');
  });
  it('the refused line tells the owner what to check', () => {
    expect(REFUSED_LINE).toBe("Your PC's AI refused the request — check the tunnel's Host header and Access token");
  });
});
