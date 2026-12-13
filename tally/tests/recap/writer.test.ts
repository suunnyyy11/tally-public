import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import type { RecapData } from '../../src/lib/recap/build';
import { claudeRecapWriter, numbersAllowed, templateWriter } from '../../src/lib/recap/writer';

const DATA: RecapData = {
  period: 'week', start: '2026-11-30', end: '2026-12-06', totalPaise: 421000, usualPaise: 360000,
  top: [
    { categoryId: 'food', name: 'Food delivery', paise: 120000 },
    { categoryId: 'shop', name: 'Shopping', paise: 90000 },
  ],
  standout: { kind: 'biggest', text: 'Biggest spend: Croma · ₹2,499 on 3 Dec' },
  renewed: [{ name: 'Netflix', paise: 64900 }], txCount: 14,
};
const EMPTY: RecapData = { period: 'month', start: '2026-11-01', end: '2026-11-30', totalPaise: 0, usualPaise: null, top: [], standout: { kind: 'quiet', text: 'A quiet month: nothing spent.' }, renewed: [], txCount: 0, highlights: [] };

function fake(reply: () => unknown) {
  const create = vi.fn<(p: unknown) => Promise<unknown>>(async () => reply());
  return { client: { messages: { create } } as unknown as Anthropic, create };
}
const text = (t: string, stop = 'end_turn') => ({ stop_reason: stop, content: [{ type: 'text', text: t }] });

describe('numbersAllowed', () => {
  it('accepts a figure that is in the data, with or without commas', () => {
    expect(numbersAllowed('You spent ₹4,210 this week.', DATA)).toBe(true);
    expect(numbersAllowed('You spent ₹4210 this week.', DATA)).toBe(true);
  });
  it('rejects an invented figure', () => {
    expect(numbersAllowed('You spent ₹9,999 this week.', DATA)).toBe(false);
  });
  it('matches rupees to paise: ₹1,200 vs 120000', () => {
    expect(numbersAllowed('Food delivery took ₹1,200.', DATA)).toBe(true);
    expect(numbersAllowed('Food delivery took ₹1,201.', DATA)).toBe(false);
  });
  it('percentages must be in the data: 17% above usual is derived and allowed, 12% is not', () => {
    expect(numbersAllowed('That is 17% above usual.', DATA)).toBe(true);
    expect(numbersAllowed('That is 12% above usual.', DATA)).toBe(false);
  });
  it('a sentence with no numbers passes', () => {
    expect(numbersAllowed('A calm week, mostly food and shopping.', DATA)).toBe(true);
    expect(numbersAllowed('Nothing to report.', EMPTY)).toBe(true);
  });
  it('day counts and dates from the data are allowed, others not', () => {
    expect(numbersAllowed('Across 14 transactions from 30 Nov to 6 Dec.', DATA)).toBe(true);
    expect(numbersAllowed('Across 15 transactions.', DATA)).toBe(false);
    expect(numbersAllowed('Over the last 7 days.', DATA)).toBe(false);
  });
  it('a number inside a larger one does not match (₹421 is not ₹4,210)', () => {
    expect(numbersAllowed('You spent ₹421.', DATA)).toBe(false);
  });
});

describe('numbersAllowed: words, suffixes, rupee roles', () => {
  it.each([
    'You spent about a hundred rupees.', 'Over two thousand rupees went out.', 'Roughly ten percent more.', 'Twice the usual.',
    'Half of it was food.', 'It was a LAKH.', 'Nineteen orders.', 'Forty orders.', 'A dozen orders.', 'Zero surprises.', 'Triple the usual.', 'Rs 1 crore.',
  ])('rejects number words: %s', (t) => {
    expect(numbersAllowed(t, DATA)).toBe(false);
  });
  it.each(['You spent 4.2k.', 'You spent 4k this week.', 'About 4 L.', 'About 4 lakh.', 'About 2cr.', 'About 4m.'])('rejects suffixed numbers: %s', (t) => {
    expect(numbersAllowed(t, DATA)).toBe(false);
  });
  it('a rupee figure must be a money figure, not just any digit run', () => {
    // 14 is a transaction count in DATA, 17 a percentage: neither is a rupee amount
    expect(numbersAllowed('You spent ₹14 this week.', DATA)).toBe(false);
    expect(numbersAllowed('You spent ₹17.', DATA)).toBe(false);
    expect(numbersAllowed('You spent Rs. 14.', DATA)).toBe(false);
    expect(numbersAllowed('You spent ₹4,210 over 14 transactions.', DATA)).toBe(true);
  });
});

describe('templateWriter', () => {
  it('is deterministic, has the figures and passes its own guard', async () => {
    const a = await templateWriter.write(DATA);
    expect(a).toBe(await templateWriter.write(DATA));
    expect(a).toContain('₹4,210');
    expect(a).toContain('Food delivery');
    expect(a).toContain('last week');
    expect(a).not.toContain('this week');
    expect(numbersAllowed(a, DATA)).toBe(true);
  });
  it('word the period relative to today', async () => {
    expect(await templateWriter.write(DATA, '2026-12-07')).toContain('last week');
    expect(await templateWriter.write(DATA, '2026-12-06')).toContain('this week');
    expect(await templateWriter.write(DATA, '2027-02-01')).toContain('from 30 Nov to 6 Dec');
    expect(await templateWriter.write({ ...EMPTY }, '2026-12-03')).toBe('Nothing spent last month.');
    expect(await templateWriter.write({ ...EMPTY }, '2026-11-20')).toBe('Nothing spent this month.');
  });
  it('handles an empty period without NaN', async () => {
    const a = await templateWriter.write(EMPTY);
    expect(a).not.toMatch(/NaN|undefined|null|-/);
    expect(numbersAllowed(a, EMPTY)).toBe(true);
  });
});

describe('claudeRecapWriter', () => {
  it('uses the model sentence when its numbers are all in the data', async () => {
    const { client, create } = fake(() => text('A steady week: ₹4,210 spent, led by Food delivery.'));
    expect(await claudeRecapWriter(client).write(DATA)).toBe('A steady week: ₹4,210 spent, led by Food delivery.');
    const req = create.mock.calls[0][0] as Record<string, unknown>;
    expect(req.model).toBe('claude-sonnet-5-5');
    expect(req.max_tokens).toBe(300);
    expect(req.thinking).toEqual({ type: 'between_tools' });
    expect(req.output_config).toEqual({ effort: 'low' });
    expect(String(req.system)).toMatch(/one/i);
    const content = (req.messages as { content: string }[])[0].content;
    expect(content).toContain('₹4,210');
    expect(JSON.parse(content).when).toBe('last week');
  });
  it('reports why it fell back, and defaults to console.warn', async () => {
    const reasons: string[] = [];
    const onFallback = (r: string) => void reasons.push(r);
    await claudeRecapWriter(fake(() => { throw new Error('503'); }).client, onFallback).write(DATA);
    await claudeRecapWriter(fake(() => text('No.', 'refusal')).client, onFallback).write(DATA);
    await claudeRecapWriter(fake(() => text('A steady', 'max_tokens')).client, onFallback).write(DATA);
    await claudeRecapWriter(fake(() => text('  ')).client, onFallback).write(DATA);
    await claudeRecapWriter(fake(() => text('You spent ₹9,999.')).client, onFallback).write(DATA);
    expect(reasons).toEqual(['error', 'refusal', 'max_tokens', 'empty', 'guard']);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await claudeRecapWriter(fake(() => text('You spent ₹9,999.')).client).write(DATA);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
  it.each([
    ['two sentences', 'You spent ₹4,210. It was a busy one.'],
    ['a url', 'See https://x.example for ₹4,210.'],
    ['an at sign', 'Mail me@x about ₹4,210.'],
    ['over 200 chars', `You spent ₹4,210 ${'and so on '.repeat(25)}.`],
  ])('guards %s', async (_n, t) => {
    const reasons: string[] = [];
    const out = await claudeRecapWriter(fake(() => text(t)).client, (r) => void reasons.push(r)).write(DATA);
    expect(out).toBe(await templateWriter.write(DATA));
    expect(reasons).toEqual(['guard']);
  });
  it('falls back to the template when the model invents a number', async () => {
    const { client } = fake(() => text('You spent ₹9,999 this week.'));
    expect(await claudeRecapWriter(client).write(DATA)).toBe(await templateWriter.write(DATA));
  });
  it('falls back on API errors, refusals, truncation and empty text', async () => {
    const want = await templateWriter.write(DATA);
    const boom = fake(() => { throw new Error('503'); });
    expect(await claudeRecapWriter(boom.client).write(DATA)).toBe(want);
    expect(await claudeRecapWriter(fake(() => text('No.', 'refusal')).client).write(DATA)).toBe(want);
    expect(await claudeRecapWriter(fake(() => text('A steady', 'max_tokens')).client).write(DATA)).toBe(want);
    expect(await claudeRecapWriter(fake(() => ({ stop_reason: 'end_turn', content: [] })).client).write(DATA)).toBe(want);
    expect(await claudeRecapWriter(fake(() => text('   ')).client).write(DATA)).toBe(want);
  });
  it('skips the API entirely for an empty period', async () => {
    const { client, create } = fake(() => text('x'));
    expect(await claudeRecapWriter(client).write(EMPTY)).toBe(await templateWriter.write(EMPTY));
    expect(create).not.toHaveBeenCalled();
  });
});
