import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import {
  autoExtractor, autoRecapWriter, claudeBreaker, memoryPauseStore, PAUSE_MS, PROBE_MS, type ClaudePause, type NoticeVariant,
} from '../../src/lib/ai/fallback';
import { classifyClaudeError } from '../../src/lib/ai/claude-errors';
import { claudeExtractor, type Extraction, type Extractor } from '../../src/lib/ingest/extract';
import { claudeRecapWriter, type RecapWriter } from '../../src/lib/recap/writer';
import type { RawEmail } from '../../src/lib/ingest/types';
import type { RecapData } from '../../src/lib/recap/build';

const api = (status: number, type: string, message: string) =>
  new Anthropic.APIError(status, { type: 'error', error: { type, message } }, `${status} ${JSON.stringify({ type: 'error', error: { type, message } })}`, undefined);

const CREDIT = api(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.');
const BILLING_402 = api(402, 'billing_error', 'Payment required');
const BILLING_403 = api(403, 'permission_error', 'Your organization has a billing issue.');
const AUTH = api(401, 'authentication_error', 'invalid x-api-key');
const RATE = api(429, 'rate_limit_error', 'Number of requests has exceeded your rate limit');
const SERVER = api(500, 'api_error', 'Internal server error');
const OVERLOADED = api(529, 'overloaded_error', 'Overloaded');
const TIMEOUT = new Anthropic.APIConnectionTimeoutError({ message: 'Request timed out.' });
const CONN = new Anthropic.APIConnectionError({ message: 'Connection error.' });
const BAD_REQ = api(400, 'invalid_request_error', 'messages: text content blocks must be non-empty');
const FORBIDDEN = api(403, 'permission_error', 'Your API key does not have permission to use the specified resource.');
const UNPROCESSABLE = api(422, 'invalid_request_error', 'bad schema');
const NOT_FOUND = api(404, 'not_found_error', 'model: claude-haiku-5-5');
const PARSE = new Anthropic.AnthropicError('Failed to parse structured output');

describe('classifyClaudeError', () => {
  it.each([
    ['credit balance 400', CREDIT, 'credit'], ['402 billing', BILLING_402, 'credit'], ['403 billing', BILLING_403, 'credit'],
    ['401 auth', AUTH, 'auth'], ['403 not billing (M7)', FORBIDDEN, 'auth'], ['404 (M7)', NOT_FOUND, 'auth'],
    ['429', RATE, 'outage'], ['500', SERVER, 'outage'], ['529', OVERLOADED, 'outage'], ['timeout', TIMEOUT, 'outage'], ['connection', CONN, 'outage'],
  ] as const)('%s -> %s', (_n, e, want) => {
    expect(classifyClaudeError(e)).toBe(want);
  });
  it.each([
    ['400 about the request', BAD_REQ], ['422', UNPROCESSABLE], ['parse failure', PARSE],
    ['programming error', new TypeError('x is not a function')], ['plain error', new Error('x')],
  ] as const)('%s -> no fallback', (_n, e) => {
    expect(classifyClaudeError(e)).toBeNull();
  });
});

const email: RawEmail = { gmailId: 'g1', from: 'a@b.c', subject: 's', date: '2026-12-01', text: 't', html: null };
const ex = (merchant: string): Extraction => ({
  is_money_event: true, kind: 'debit', amount_rupees: 10, date: '2026-12-01', merchant, category: null, payment_method: null,
  last4: null, order_ref: null, to_person: false, recurring: false, cycle: 'none', next_renewal: null, trial_ends: null, confidence: 'high',
});

function clockAt(iso: string) {
  let t = Date.parse(iso);
  return { now: () => new Date(t), advance: (ms: number) => { t += ms; } };
}

function setup(claudeImpl: () => Promise<Extraction | null>, localImpl: () => Promise<Extraction | null> = async () => ex('Local')) {
  const clock = clockAt('2026-12-10T10:00:00.000Z');
  const store = memoryPauseStore();
  const paused: ClaudePause[] = [];
  const notices: Array<[string, NoticeVariant]> = [];
  const breaker = claudeBreaker(store, {
    now: clock.now, onPause: async (p, variant) => { paused.push(p); notices.push([p.reason, variant]); }, log: () => {},
  });
  const claude = { extract: vi.fn(claudeImpl) };
  const local = { extract: vi.fn(localImpl), lastModel: () => 'gpt-oss:20b' };
  const auto = autoExtractor({ claude, local, breaker });
  return { clock, store, paused, notices, claude, local, auto };
}

describe('autoExtractor', () => {
  it('Claude answers -> Claude result, model recorded, Ollama not called', async () => {
    const s = setup(async () => ex('Claude'));
    expect(await s.auto.extract(email, 'b', [])).toEqual(ex('Claude'));
    expect(s.auto.lastModel?.()).toBe('claude-haiku-5-5');
    expect(s.local.extract).not.toHaveBeenCalled();
  });

  it('Claude null (refusal / bad output) stays null: no fallback', async () => {
    const s = setup(async () => null);
    expect(await s.auto.extract(email, 'b', [])).toBeNull();
    expect(s.local.extract).not.toHaveBeenCalled();
    expect(s.store.value).toBeNull();
  });

  it.each([['credit', CREDIT], ['auth', AUTH], ['outage', RATE], ['outage', OVERLOADED], ['outage', TIMEOUT], ['outage', SERVER]] as const)(
    'fallback-worthy (%s): the same call is retried once on Ollama', async (reason, err) => {
      const s = setup(async () => { throw err; });
      expect(await s.auto.extract(email, 'b', [])).toEqual(ex('Local'));
      expect(s.local.extract).toHaveBeenCalledTimes(1);
      expect(s.local.extract.mock.calls[0]).toEqual([email, 'b', []]);
      expect(s.auto.lastModel?.()).toBe('gpt-oss:20b');
      expect(s.store.value?.reason).toBe(reason);
    },
  );

  it('not fallback-worthy errors propagate unchanged and do not trip the breaker', async () => {
    const boom = new TypeError('bug');
    const s = setup(async () => { throw boom; });
    await expect(s.auto.extract(email, 'b', [])).rejects.toBe(boom);
    expect(s.local.extract).not.toHaveBeenCalled();
    expect(s.store.value).toBeNull();
  });

  it('credit failure pauses Claude for 6 hours; expiry tries Claude again automatically', async () => {
    let claudeUp = false;
    const s = setup(async () => { if (!claudeUp) throw CREDIT; return ex('Claude'); });
    await s.auto.extract(email, 'b', []);
    expect(s.store.value).toEqual({ reason: 'credit', since: '2026-12-10T10:00:00.000Z', until: '2026-12-10T16:00:00.000Z', at: '2026-12-10T10:00:00.000Z' });
    expect(PAUSE_MS.credit).toBe(6 * 3600_000);
    s.clock.advance(6 * 3600_000 - 1000);
    claudeUp = true;
    expect(await s.auto.extract(email, 'b', [])).toEqual(ex('Local'));
    expect(s.claude.extract).toHaveBeenCalledTimes(1); // skipped while paused
    s.clock.advance(2000);
    expect(await s.auto.extract(email, 'b', [])).toEqual(ex('Claude'));
    expect(s.claude.extract).toHaveBeenCalledTimes(2);
    expect(s.store.value).toBeNull(); // cleared once Claude works again
  });

  it('outage failure pauses for 10 minutes', async () => {
    const s = setup(async () => { throw OVERLOADED; });
    await s.auto.extract(email, 'b', []);
    expect(s.store.value?.until).toBe('2026-12-10T10:10:00.000Z');
    s.clock.advance(9 * 60_000);
    await s.auto.extract(email, 'b', []);
    expect(s.claude.extract).toHaveBeenCalledTimes(1);
    s.clock.advance(2 * 60_000);
    await s.auto.extract(email, 'b', []);
    expect(s.claude.extract).toHaveBeenCalledTimes(2);
  });

  it('both down -> the transient throw (email retried later)', async () => {
    const down = new Error('Extraction request failed: Ollama is not reachable');
    const s = setup(async () => { throw CREDIT; }, async () => { throw down; });
    await expect(s.auto.extract(email, 'b', [])).rejects.toBe(down);
    // while paused, Ollama down is still the transient throw
    await expect(s.auto.extract(email, 'b', [])).rejects.toBe(down);
  });

  it('I3: local down while paused for credit -> Claude is probed at most every 10 minutes; a top-up resumes', async () => {
    const down = new Error('Extraction request failed: Ollama is not reachable');
    let credit = false;
    const s = setup(async () => { if (!credit) throw CREDIT; return ex('Claude'); }, async () => { throw down; });
    await expect(s.auto.extract(email, 'b', [])).rejects.toBe(down); // trips; no immediate re-probe
    expect(s.claude.extract).toHaveBeenCalledTimes(1);
    s.clock.advance(5 * 60_000);
    await expect(s.auto.extract(email, 'b', [])).rejects.toBe(down);
    expect(s.claude.extract).toHaveBeenCalledTimes(1); // not due yet
    s.clock.advance(5 * 60_000);
    await expect(s.auto.extract(email, 'b', [])).rejects.toBe(down);
    expect(s.claude.extract).toHaveBeenCalledTimes(2); // probed, still no credit: re-tripped
    expect(s.store.value?.since).toBe('2026-12-10T10:00:00.000Z');
    expect(PROBE_MS).toBe(10 * 60_000);
    credit = true;
    s.clock.advance(10 * 60_000);
    expect(await s.auto.extract(email, 'b', [])).toEqual(ex('Claude'));
    expect(s.store.value).toBeNull();
    expect(s.auto.lastModel?.()).toBe('claude-haiku-5-5');
  });

  it('I3: no probe while paused for an outage (it lapses in 10 minutes anyway)', async () => {
    const down = new Error('Extraction request failed: Ollama is not reachable');
    const s = setup(async () => { throw OVERLOADED; }, async () => { throw down; });
    await expect(s.auto.extract(email, 'b', [])).rejects.toBe(down);
    s.clock.advance(9 * 60_000);
    await expect(s.auto.extract(email, 'b', [])).rejects.toBe(down);
    expect(s.claude.extract).toHaveBeenCalledTimes(1);
    expect(s.notices).toEqual([]);
  });

  it('I3: the notice says "local" only once local answered, "down" when it could not', async () => {
    let localUp = false;
    const s = setup(async () => { throw CREDIT; }, async () => { if (!localUp) throw new Error('down'); return ex('Local'); });
    await expect(s.auto.extract(email, 'b', [])).rejects.toThrow('down');
    expect(s.notices).toEqual([['credit', 'down']]);
    await expect(s.auto.extract(email, 'b', [])).rejects.toThrow('down');
    expect(s.notices).toEqual([['credit', 'down']]);
    localUp = true;
    await s.auto.extract(email, 'b', []);
    await s.auto.extract(email, 'b', []);
    expect(s.notices).toEqual([['credit', 'down'], ['credit', 'local']]);
  });

  it('notifies once per pause, never for an outage', async () => {
    const s = setup(async () => { throw CREDIT; });
    await s.auto.extract(email, 'b', []);
    await s.auto.extract(email, 'b', []);
    expect(s.paused).toHaveLength(1);
    // pause expires, Claude still out of credit: same pause continues, no second notice
    s.clock.advance(7 * 3600_000);
    await s.auto.extract(email, 'b', []);
    expect(s.claude.extract).toHaveBeenCalledTimes(2);
    expect(s.paused).toHaveLength(1);
    expect(s.store.value?.since).toBe('2026-12-10T10:00:00.000Z');

    const o = setup(async () => { throw RATE; });
    await o.auto.extract(email, 'b', []);
    expect(o.paused).toHaveLength(0);
  });

  it('a new pause after Claude recovered notifies again; key revoked is its own reason', async () => {
    let mode: 'credit' | 'ok' | 'auth' = 'credit';
    const s = setup(async () => {
      if (mode === 'credit') throw CREDIT;
      if (mode === 'auth') throw AUTH;
      return ex('Claude');
    });
    await s.auto.extract(email, 'b', []);
    s.clock.advance(7 * 3600_000);
    mode = 'ok';
    await s.auto.extract(email, 'b', []);
    mode = 'auth';
    await s.auto.extract(email, 'b', []);
    expect(s.paused.map((p) => p.reason)).toEqual(['credit', 'auth']);
  });

  it('a failing pause store never breaks extraction', async () => {
    const breaker = claudeBreaker(
      { get: async () => { throw new Error('db down'); }, trip: async () => { throw new Error('db down'); }, clear: async () => {} },
      { now: () => new Date(), log: () => {} },
    );
    const auto = autoExtractor({ claude: { extract: async () => { throw CREDIT; } }, local: { extract: async () => ex('Local') }, breaker });
    expect(await auto.extract(email, 'b', [])).toEqual(ex('Local'));
  });

  it('works with the real Claude extractor: credit 400 reaches the fallback instead of failing the email', async () => {
    const client = { messages: { parse: async () => { throw CREDIT; } } } as unknown as Anthropic;
    const s = setup(async () => null);
    const auto = autoExtractor({ claude: claudeExtractor(client, { escalate: (e) => classifyClaudeError(e) !== null }), local: s.local, breaker: claudeBreaker(s.store, { now: s.clock.now, log: () => {} }) });
    expect(await auto.extract(email, 'b', [])).toEqual(ex('Local'));
  });

  it('I1: the Anthropic-only extractor treats a credit 400 as transient (thrown), other 400s still fail the email', async () => {
    const credit = { messages: { parse: async () => { throw CREDIT; } } } as unknown as Anthropic;
    await expect(claudeExtractor(credit).extract(email, 'b', [])).rejects.toThrow(/Extraction request failed/);
    const billing = { messages: { parse: async () => { throw BILLING_403; } } } as unknown as Anthropic;
    await expect(claudeExtractor(billing).extract(email, 'b', [])).rejects.toThrow(/Extraction request failed/);
    const bad = { messages: { parse: async () => { throw BAD_REQ; } } } as unknown as Anthropic;
    expect(await claudeExtractor(bad).extract(email, 'b', [])).toBeNull();
  });

  it('M5: a parse failure records the model that was asked', async () => {
    const client = { messages: { parse: async () => { throw PARSE; } } } as unknown as Anthropic;
    const e = claudeExtractor(client);
    expect(await e.extract(email, 'b', [])).toBeNull();
    expect(e.lastModel?.()).toBe('claude-haiku-5-5');
  });
});

const DATA: RecapData = {
  period: 'week', start: '2026-11-30', end: '2026-12-06', totalPaise: 421000, usualPaise: 360000,
  top: [{ categoryId: 'food', name: 'Food delivery', paise: 120000 }],
  standout: { kind: 'biggest', text: 'Biggest spend: Croma · ₹2,499 on 3 Dec' }, renewed: [], txCount: 14,
};

describe('autoRecapWriter', () => {
  const localWriter = (): RecapWriter & { write: ReturnType<typeof vi.fn> } => ({ write: vi.fn(async () => 'Local wording.'), lastModel: () => 'gpt-oss:20b' });

  it('Claude wording when Claude works; model recorded', async () => {
    const client = { messages: { create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Claude wording.' }] }) } } as unknown as Anthropic;
    const local = localWriter();
    const w = autoRecapWriter({ claude: claudeRecapWriter(client, () => {}, { escalate: (e) => classifyClaudeError(e) !== null }), local, breaker: claudeBreaker(memoryPauseStore(), { now: () => new Date(), log: () => {} }) });
    expect(await w.write(DATA)).toBe('Claude wording.');
    expect(w.lastModel?.()).toBe('claude-sonnet-5-5');
    expect(local.write).not.toHaveBeenCalled();
  });

  it('credit failure -> Ollama wording, breaker set, local notice', async () => {
    const client = { messages: { create: async () => { throw CREDIT; } } } as unknown as Anthropic;
    const store = memoryPauseStore();
    const local = localWriter();
    const w = autoRecapWriter({ claude: claudeRecapWriter(client, () => {}, { escalate: (e) => classifyClaudeError(e) !== null }), local, breaker: claudeBreaker(store, { now: () => new Date(), log: () => {} }) });
    expect(await w.write(DATA)).toBe('Local wording.');
    expect(w.lastModel?.()).toBe('gpt-oss:20b');
    expect(store.value?.reason).toBe('credit');
  });

  it('Claude guard rejection stays the template (no fallback)', async () => {
    const client = { messages: { create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'You spent ₹9,999.' }] }) } } as unknown as Anthropic;
    const local = localWriter();
    const w = autoRecapWriter({ claude: claudeRecapWriter(client, () => {}, { escalate: (e) => classifyClaudeError(e) !== null }), local, breaker: claudeBreaker(memoryPauseStore(), { now: () => new Date(), log: () => {} }) });
    expect(await w.write(DATA)).toMatch(/^You spent ₹4,210/);
    expect(w.lastModel?.()).toBeNull();
    expect(local.write).not.toHaveBeenCalled();
  });

  it('the Claude-only writer still falls back to the template on a credit error', async () => {
    const client = { messages: { create: async () => { throw CREDIT; } } } as unknown as Anthropic;
    const w = claudeRecapWriter(client, () => {});
    expect(await w.write(DATA)).toMatch(/^You spent ₹4,210/);
    expect(w.lastModel?.()).toBeNull();
  });
});

describe('lastModel on the plain extractors', () => {
  it('claude extractor reports haiku after an answer', async () => {
    const client = { messages: { parse: async () => ({ stop_reason: 'end_turn', parsed_output: ex('X') }) } } as unknown as Anthropic;
    const e: Extractor = claudeExtractor(client);
    await e.extract(email, 'b', []);
    expect(e.lastModel?.()).toBe('claude-haiku-5-5');
  });
});
