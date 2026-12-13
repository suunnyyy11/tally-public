import { describe, expect, it, vi } from 'vitest';
import { ollamaExtractor, ollamaRecapWriter, OLLAMA_TIMEOUT_MS } from '../../src/lib/ai/ollama';
import { AiConfigError, type Extraction } from '../../src/lib/ingest/extract';
import type { RawEmail } from '../../src/lib/ingest/types';
import type { RecapData } from '../../src/lib/recap/build';

const CFG = { baseUrl: 'http://127.0.0.1:11434', model: 'gpt-oss:20b', headers: {} as Record<string, string> };
const CATS = ['Food delivery', 'Shopping', 'People', 'Other'];
const email: RawEmail = { gmailId: 'g1', from: 'alerts@hdfcbank.net', subject: 'You spent Rs 1299', date: '2026-12-01', text: 'Rs 1299 spent at Swiggy', html: null };
const base: Extraction = {
  is_money_event: true, kind: 'debit', amount_rupees: 1299, date: '2026-12-01', merchant: 'Swiggy', category: 'Food delivery',
  payment_method: 'card', last4: '1234', order_ref: null, to_person: false, recurring: false, cycle: 'none',
  next_renewal: null, trial_ends: null, confidence: 'high',
};

type Call = { url: string; init: RequestInit & { body: string } };
function fakeFetch(reply: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init as Call['init'] };
    calls.push(call);
    return reply(call);
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}
const chat = (content: string, done_reason = 'stop') =>
  new Response(JSON.stringify({ model: CFG.model, message: { role: 'assistant', content }, done: true, done_reason }), { status: 200 });

describe('ollamaExtractor', () => {
  it('valid JSON -> the extraction, and records the model', async () => {
    const { fetch } = fakeFetch(() => chat(JSON.stringify(base)));
    const ex = ollamaExtractor(CFG, { fetch });
    expect(await ex.extract(email, 'Rs 1299 spent at Swiggy', CATS)).toEqual(base);
    expect(ex.lastModel?.()).toBe('gpt-oss:20b');
  });

  it('sends POST /api/chat with stream false, format schema, temperature 0, model, the same prompt and email text', async () => {
    const { fetch, calls } = fakeFetch(() => chat(JSON.stringify(base)));
    await ollamaExtractor(CFG, { fetch }).extract(email, 'Rs 1299 spent at Swiggy', CATS);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://127.0.0.1:11434/api/chat');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(calls[0].init.body);
    expect(body.model).toBe('gpt-oss:20b');
    expect(body.stream).toBe(false);
    expect(body.options).toEqual({ temperature: 0, num_ctx: 8192 });
    expect(body.think).toBe('low');
    expect(body.format.type).toBe('object');
    expect(Object.keys(body.format.properties)).toContain('amount_rupees');
    expect(body.format.required).toContain('kind');
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toMatch(/You extract money facts/);
    expect(body.messages[1].role).toBe('user');
    for (const s of [email.from, email.subject, email.date, 'Rs 1299 spent at Swiggy', 'Food delivery', 'People']) expect(body.messages[1].content).toContain(s);
  });

  it('does not send think to a non gpt-oss model', async () => {
    const { fetch, calls } = fakeFetch(() => chat(JSON.stringify(base)));
    await ollamaExtractor({ ...CFG, model: 'qwen3-coder:30b' }, { fetch }).extract(email, 'b', CATS);
    expect(JSON.parse(calls[0].init.body).think).toBeUndefined();
  });

  it('invalid JSON, schema mismatch, truncation or empty -> null (the failed path)', async () => {
    for (const r of [
      () => chat('not json at all'),
      () => chat(JSON.stringify({ ...base, kind: 'bribe' })),
      () => chat(JSON.stringify({ amount_rupees: 5 })),
      () => chat(JSON.stringify(base), 'length'),
      () => chat(''),
      () => new Response('{"message":', { status: 200 }),
    ]) {
      const { fetch } = fakeFetch(r);
      expect(await ollamaExtractor(CFG, { fetch }).extract(email, 'b', CATS)).toBeNull();
    }
  });

  it('M5: a failed (null) result still records the model that was asked', async () => {
    for (const r of [() => chat('not json'), () => new Response('{"message":', { status: 200 })]) {
      const { fetch } = fakeFetch(r);
      const ex = ollamaExtractor(CFG, { fetch });
      expect(await ex.extract(email, 'b', CATS)).toBeNull();
      expect(ex.lastModel?.()).toBe('gpt-oss:20b');
    }
  });

  it('M3: the unreachable message names the origin only', async () => {
    const { fetch } = fakeFetch(() => { throw new TypeError('fetch failed'); });
    await expect(ollamaExtractor({ ...CFG, baseUrl: 'http://127.0.0.1:11434/proxy' }, { fetch }).extract(email, 'b', CATS))
      .rejects.toThrow('Extraction request failed: Ollama is not reachable at http://127.0.0.1:11434 (is it running?)');
  });

  it('accepts JSON wrapped in a code fence', async () => {
    const { fetch } = fakeFetch(() => chat('```json\n' + JSON.stringify(base) + '\n```'));
    expect(await ollamaExtractor(CFG, { fetch }).extract(email, 'b', CATS)).toEqual(base);
  });

  it('connection refused -> the transient throw (email retried), not a config error', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' }) });
    const { fetch } = fakeFetch(() => { throw refused; });
    const p = ollamaExtractor(CFG, { fetch }).extract(email, 'b', CATS);
    await expect(p).rejects.toThrow(/Extraction request failed: Ollama/);
    await expect(p).rejects.not.toBeInstanceOf(AiConfigError);
  });

  it('5xx and timeout -> the transient throw', async () => {
    for (const r of [
      () => new Response('{"error":"boom"}', { status: 500 }),
      () => new Response('', { status: 503 }),
      () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); },
    ]) {
      const { fetch } = fakeFetch(r);
      await expect(ollamaExtractor(CFG, { fetch }).extract(email, 'b', CATS)).rejects.toThrow(/Extraction request failed: Ollama/);
    }
  });

  it('404 model not found -> config error with the pull command', async () => {
    const { fetch } = fakeFetch(() => new Response('{"error":"model \\"gpt-oss:20b\\" not found, try pulling it first"}', { status: 404 }));
    const p = ollamaExtractor(CFG, { fetch }).extract(email, 'b', CATS);
    await expect(p).rejects.toBeInstanceOf(AiConfigError);
    await expect(p).rejects.toThrow('Ollama model gpt-oss:20b not found — run: ollama pull gpt-oss:20b');
  });

  it('other 4xx -> config error (retried later, never a failed email)', async () => {
    const { fetch } = fakeFetch(() => new Response('{"error":"bad format"}', { status: 400 }));
    await expect(ollamaExtractor(CFG, { fetch }).extract(email, 'b', CATS)).rejects.toBeInstanceOf(AiConfigError);
  });

  it('uses the 120 s timeout', () => {
    expect(OLLAMA_TIMEOUT_MS).toEqual({ extract: 120_000, recap: 120_000 });
  });
});

const DATA: RecapData = {
  period: 'week', start: '2026-11-30', end: '2026-12-06', totalPaise: 421000, usualPaise: 360000,
  top: [{ categoryId: 'food', name: 'Food delivery', paise: 120000 }],
  standout: { kind: 'biggest', text: 'Biggest spend: Croma · ₹2,499 on 3 Dec' },
  renewed: [], txCount: 14,
};

describe('ollamaRecapWriter', () => {
  it('returns a sentence that passes the guard and records the model', async () => {
    const { fetch, calls } = fakeFetch(() => chat('You spent ₹4,210 last week, mostly on Food delivery.'));
    const w = ollamaRecapWriter(CFG, { fetch });
    expect(await w.write(DATA)).toBe('You spent ₹4,210 last week, mostly on Food delivery.');
    expect(w.lastModel?.()).toBe('gpt-oss:20b');
    const body = JSON.parse(calls[0].init.body);
    expect(body.messages[0].content).toMatch(/one friendly sentence/);
    expect(JSON.parse(body.messages[1].content).spent).toBe('₹4,210');
    expect(body.options).toEqual({ temperature: 0, num_ctx: 8192 });
    expect(body.format).toBeUndefined();
  });

  it('a bad number -> template fallback, model null', async () => {
    const { fetch } = fakeFetch(() => chat('You spent ₹9,999 last week.'));
    const w = ollamaRecapWriter(CFG, { fetch, onFallback: () => {} });
    expect(await w.write(DATA)).toBe('You spent ₹4,210 last week, 17% above usual, led by Food delivery.');
    expect(w.lastModel?.()).toBeNull();
  });

  it('Ollama down -> template, never throws', async () => {
    const { fetch } = fakeFetch(() => { throw new TypeError('fetch failed'); });
    const w = ollamaRecapWriter(CFG, { fetch, onFallback: () => {} });
    expect(await w.write(DATA)).toMatch(/^You spent ₹4,210/);
    expect(w.lastModel?.()).toBeNull();
  });
});

describe('ollama extra headers', () => {
  const HCFG = { ...CFG, headers: { 'CF-Access-Client-Id': 'id-1', 'CF-Access-Client-Secret': 'sec-1' } };
  it('extractor sends the configured headers on /api/chat, plus content-type', async () => {
    const { fetch, calls } = fakeFetch(() => chat(JSON.stringify(base)));
    await ollamaExtractor(HCFG, { fetch }).extract(email, 'Rs 1299 spent at Swiggy', CATS);
    expect(calls[0].init.headers).toMatchObject({ 'content-type': 'application/json', 'CF-Access-Client-Id': 'id-1', 'CF-Access-Client-Secret': 'sec-1' });
  });
  it('a configured header cannot replace content-type', async () => {
    const { fetch, calls } = fakeFetch(() => chat(JSON.stringify(base)));
    await ollamaExtractor({ ...CFG, headers: { 'Content-Type': 'text/plain' } }, { fetch }).extract(email, 'x', CATS);
    const h = new Headers(calls[0].init.headers as HeadersInit);
    expect(h.get('content-type')).toBe('application/json');
  });
  it('an unreachable error does not contain a header value', async () => {
    const fetch = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof globalThis.fetch;
    const err = await ollamaExtractor(HCFG, { fetch }).extract(email, 'x', CATS).catch((e) => e as Error);
    expect(String((err as Error).message)).not.toMatch(/sec-1|id-1/);
  });
  it('a 4xx error does not contain a header value', async () => {
    const { fetch } = fakeFetch(() => new Response('denied', { status: 403 }));
    const err = await ollamaExtractor(HCFG, { fetch }).extract(email, 'x', CATS).catch((e) => e as Error);
    expect(String((err as Error).message)).not.toMatch(/sec-1|id-1/);
  });
});

describe('ollama redirects and error bodies', () => {
  it('sends redirect: manual', async () => {
    const { fetch, calls } = fakeFetch(() => chat(JSON.stringify(base)));
    await ollamaExtractor(CFG, { fetch }).extract(email, 'x', CATS);
    expect(calls[0].init.redirect).toBe('manual');
  });
  it('a 302 is a transient error naming the status only', async () => {
    const { fetch } = fakeFetch(() => new Response('', { status: 302, headers: { location: 'https://evil.example/hunter2' } }));
    const err = (await ollamaExtractor(CFG, { fetch }).extract(email, 'x', CATS).catch((e) => e)) as Error;
    expect(err).not.toBeInstanceOf(AiConfigError);
    expect(err.message).toMatch(/^Extraction request failed: Ollama .*302/);
    expect(err.message).not.toMatch(/evil|hunter2/);
  });
  it('a 4xx error reports the status code only, not the body', async () => {
    const { fetch } = fakeFetch(() => new Response('secret-body-text', { status: 400 }));
    const err = (await ollamaExtractor(CFG, { fetch }).extract(email, 'x', CATS).catch((e) => e)) as Error;
    expect(err).toBeInstanceOf(AiConfigError);
    expect(err.message).toContain('400');
    expect(err.message).not.toMatch(/secret-body-text/);
  });
});


describe('timeout over a tunnel', () => {
  const seen = async (baseUrl: string) => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    const { fetch } = fakeFetch(() => chat(JSON.stringify(base)));
    await ollamaExtractor({ ...CFG, baseUrl }, { fetch }).extract(email, 'b', CATS);
    const v = spy.mock.calls[0][0];
    spy.mockRestore();
    return v;
  };
  it('is capped at 95 s for a non-local address (Cloudflare gives up at 100 s)', async () => {
    expect(await seen('https://ollama.example.com')).toBe(95_000);
  });
  it('stays 120 s for localhost', async () => {
    expect(await seen('http://127.0.0.1:11434')).toBe(120_000);
  });
});
