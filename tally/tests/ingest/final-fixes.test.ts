import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { normaliseRefs, upiRef } from '@/lib/ingest/refs';
import { planIngest, type IngestAction } from '@/lib/ingest/plan';
import { claudeExtractor, scoreExtraction, validateExtraction } from '@/lib/ingest/extract';
import { cleanBody, excerpt, htmlToText, sanitizeText } from '@/lib/ingest/clean';
import { googleGmailSource, GmailAuthError, GmailTransientError } from '@/lib/ingest/gmail';
import { lastMonthSummary } from '@/lib/money/insights';
import { spentInMonth } from '@/lib/money/totals';
import { buildSuggestions } from '@/lib/suggest/rules';
import { weeklyRecap } from '@/lib/recap/build';
import type { Extraction, RawEmail } from '@/lib/ingest/types';
import type { Category, Tx } from '@/lib/money/types';
import { tx } from '../money/fixtures';

const CATS: Category[] = [
  { id: 'c-food', name: 'Food delivery', kind: 'spend', sort: 1, isSystem: false },
  { id: 'c-people', name: 'People', kind: 'spend', sort: 5, isSystem: false },
  { id: 'c-other', name: 'Other', kind: 'spend', sort: 6, isSystem: true },
  { id: 'c-income', name: 'Income', kind: 'income', sort: 7, isSystem: true },
];
const NAMES = CATS.map((c) => c.name);
const X: Extraction = {
  is_money_event: true, kind: 'debit', amount_rupees: 486, date: '2026-10-12', merchant: 'Swiggy',
  category: 'Food delivery', payment_method: null, last4: null, order_ref: null, to_person: false,
  recurring: false, cycle: 'none', next_renewal: null, trial_ends: null, confidence: 'high',
};
const mail = (date = '2026-10-12'): RawEmail => ({ gmailId: 'g', from: 'a@b.c', subject: 's', date, text: '', html: null });
function plan(x: Partial<Extraction>, existing: Tx[], upi: string | null = null): IngestAction {
  const full = { ...X, ...x };
  const v = validateExtraction(full, mail(), NAMES);
  return planIngest({ x: full, v: v.ok ? v : undefined, email: mail(), existing, ruleCategoryId: null, categories: CATS, upiRef: upi });
}

describe('C1: bank and UPI references are never order refs', () => {
  it('upiRef lives in refs.ts', () => {
    expect(upiRef('Sent Rs.250 UPI Ref 634512345678')).toBe('634512345678');
  });
  it('an order_ref equal to the UPI ref in the text moves to upi_ref', () => {
    const r = normaliseRefs({ ...X, order_ref: '634512345678' }, 'Rs 486 debited. UPI Ref No 634512345678');
    expect(r.x.order_ref).toBeNull();
    expect(r.upiRef).toBe('634512345678');
  });
  it('a bare order_ref on a bank alert is a bank ref: 12 digits become the UPI ref, others are dropped', () => {
    // Narrowed by the follow-up (N2): only bank alerts, and only exactly 12 digits become a UPI ref.
    expect(normaliseRefs({ ...X, order_ref: '634512345678' }, 'Rs 486 debited from A/c XX1234')).toMatchObject({ x: { order_ref: null }, upiRef: '634512345678' });
    expect(normaliseRefs({ ...X, order_ref: '4123456789' }, 'Rs 486 debited from card')).toMatchObject({ x: { order_ref: null }, upiRef: null });
    expect(normaliseRefs({ ...X, order_ref: '1234567890123456' }, 'IMPS')).toMatchObject({ x: { order_ref: '1234567890123456' }, upiRef: null });
  });
  it('a merchant order number stays an order ref; a receipt with digits-only order number keeps it', () => {
    expect(normaliseRefs({ ...X, kind: 'receipt', order_ref: 'SW-84213907' }, 'Order SW-84213907')).toMatchObject({ x: { order_ref: 'SW-84213907' }, upiRef: null });
    expect(normaliseRefs({ ...X, kind: 'receipt', order_ref: '4123456789' }, 'Order 4123456789')).toMatchObject({ x: { order_ref: '4123456789' }, upiRef: null });
  });
  it('a given ref (from an SMS) wins over the text', () => {
    expect(normaliseRefs({ ...X, order_ref: null }, 'no ref', '634500000001').upiRef).toBe('634500000001');
  });
  it('bank row (upi R) + receipt (order ref) link; receipt fills order ref', () => {
    const bank = tx({ id: 'b', date: '2026-10-12', amountPaise: 48600, merchant: 'Swiggy', upiRef: '634512345678' });
    expect(plan({ kind: 'receipt', order_ref: 'SW-1' }, [bank])).toMatchObject({ type: 'link', txId: 'b', orderRef: 'SW-1' });
  });
  it('two bank alerts with different refs, same amount and day -> a clean second insert', () => {
    const a = tx({ id: 'a', date: '2026-10-12', amountPaise: 48600, merchant: 'Swiggy', upiRef: '634500000001' });
    const r = plan({}, [a], '634500000002');
    expect(r.type).toBe('insert');
    if (r.type === 'insert') expect(r.row).toMatchObject({ needs_check: false, upi_ref: '634500000002' });
  });
  it('scoreExtraction compares order_ref (null vs value counts)', () => {
    expect(scoreExtraction(X, { ...X, order_ref: '634512345678' }).order_ref).toBe(false);
    expect(scoreExtraction({ ...X, order_ref: 'SW-1' }, { ...X, order_ref: 'SW-1' }).order_ref).toBe(true);
    expect(scoreExtraction(X, X).order_ref).toBe(true);
    expect(scoreExtraction(X, null).order_ref).toBe(false);
  });
});

describe('I2: transfer and refunded rows are link-only dedup candidates', () => {
  it('a bank email for a row marked "Just a transfer" links, nothing changes', () => {
    const t = tx({ id: 'tr', date: '2026-10-12', amountPaise: 48600, countedPaise: 0, kind: 'transfer', merchant: 'Swiggy' });
    expect(plan({}, [t])).toMatchObject({ type: 'link', txId: 'tr' });
  });
  it('a second email for a refunded purchase links to it', () => {
    // Narrowed by O1: only a message dated no later than the refund (or an exact ref) links.
    const t = tx({ id: 'rf', date: '2026-10-12', amountPaise: 48600, merchant: 'Swiggy', status: 'refunded' });
    const refund = tx({ id: 'r', date: '2026-10-13', amountPaise: 48600, countedPaise: 0, kind: 'refund', merchant: 'Swiggy', refundOf: 'rf' });
    expect(plan({}, [t, refund])).toMatchObject({ type: 'link', txId: 'rf' });
  });
  it('a refund still targets only an active purchase', () => {
    const t = tx({ id: 'rf', date: '2026-10-10', amountPaise: 48600, merchant: 'Swiggy', status: 'refunded' });
    const r = plan({ kind: 'refund' }, [t]);
    expect(r).toMatchObject({ type: 'insert', row: { kind: 'refund', needs_check: true, refund_of: null } });
  });
});

describe('I5: poison characters', () => {
  it('sanitizeText strips NUL and replaces lone surrogates', () => {
    expect(sanitizeText('a\u0000b')).toBe('ab');
    expect(sanitizeText('x\uD800y')).toBe('x�y');
    expect(sanitizeText('x\uDC00')).toBe('x�');
    expect(sanitizeText('ok 😀')).toBe('ok 😀');
  });
  it('&#0; and &#xD800; never reach the cleaned body', () => {
    const body = cleanBody({ ...mail(), text: '', html: '<p>Paid&#0; Rs 10&#xD800; &#55296;</p>' });
    expect(body).not.toMatch(/\u0000/);
    expect(/[\uD800-\uDFFF]/.test(body)).toBe(false);
    expect(htmlToText('a&#0;b')).toBe('ab');
  });
  it('excerpt slices by code points: an emoji at the 300 boundary is not split', () => {
    const s = `${'a'.repeat(299)}😀tail`;
    const e = excerpt(s);
    expect(Array.from(e)).toHaveLength(300);
    expect(e.endsWith('😀')).toBe(true);
    expect(/[\uD800-\uDBFF]$/.test(excerpt(`${'a'.repeat(299)}😀`.slice(0, 300) + 'zz'))).toBe(false);
  });
  it('cleanBody caps by code points without leaving a lone surrogate', () => {
    const body = cleanBody({ ...mail(), text: `${'a'.repeat(3999)}😀more` });
    expect(/[\uD800-\uDBFF]$/.test(body)).toBe(false);
  });
});

describe('I6: lastMonthSummary spent equals spentInMonth', () => {
  it('subtracts untied cashback, floored at 0', () => {
    const m = { year: 2026, month: 11 };
    const txs = [
      tx({ date: '2026-11-03', amountPaise: 100000, source: 'email' }),
      tx({ date: '2026-11-09', amountPaise: 5000, countedPaise: 5000, kind: 'cashback' }),
    ];
    expect(lastMonthSummary(txs, m)!.spentPaise).toBe(spentInMonth(txs, m));
    expect(spentInMonth(txs, m)).toBe(95000);
  });
});

describe('gmail token endpoint', () => {
  beforeEach(() => {
    process.env.GOOGLE_CLIENT_ID = 'cid';
    process.env.GOOGLE_CLIENT_SECRET = 'sec';
  });
  afterEach(() => vi.unstubAllGlobals());
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('invalid_client (401) and other 4xx are config errors, not expiry', async () => {
    for (const [body, status] of [[{ error: 'invalid_client' }, 401], [{ error: 'unauthorized_client' }, 400], [{}, 403]] as const) {
      vi.stubGlobal('fetch', vi.fn(async () => json(body, status)));
      const err = await googleGmailSource('rt').listIds('q').catch((e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(GmailAuthError);
      expect(err).not.toBeInstanceOf(GmailTransientError);
    }
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'invalid_grant' }, 400)));
    await expect(googleGmailSource('rt').listIds('q')).rejects.toBeInstanceOf(GmailAuthError);
  });
  it('listIds pages through up to 5000 ids', async () => {
    let page = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('oauth2')) return json({ access_token: 'tok' });
      page++;
      return json({ messages: Array.from({ length: 500 }, (_, i) => ({ id: `m${page}-${i}` })), nextPageToken: `p${page}` });
    }));
    const ids = await googleGmailSource('rt').listIds('q');
    expect(ids).toHaveLength(5000);
    expect(page).toBe(10);
  });
});

describe('extract: programming errors are not swallowed', () => {
  const email = mail();
  const throwing = (err: unknown) => ({ messages: { parse: async () => { throw err; } } }) as unknown as Anthropic;
  it('rethrows TypeError and ReferenceError', async () => {
    await expect(claudeExtractor(throwing(new TypeError('x is not a function'))).extract(email, 'b', NAMES)).rejects.toBeInstanceOf(TypeError);
    await expect(claudeExtractor(throwing(new ReferenceError('y'))).extract(email, 'b', NAMES)).rejects.toBeInstanceOf(ReferenceError);
  });
  it('still returns null for a parse/format error', async () => {
    expect(await claudeExtractor(throwing(new SyntaxError('Unexpected token'))).extract(email, 'b', NAMES)).toBeNull();
    expect(await claudeExtractor(throwing(new Anthropic.AnthropicError('Failed to parse'))).extract(email, 'b', NAMES)).toBeNull();
  });
});

describe('suggestion text uses clean merchant labels', () => {
  it('double charge and unusual titles have no control characters and are capped', () => {
    const evil = `Evil\n\u0007Shop ${'x'.repeat(80)}`;
    const t = (id: string, date: string, rupees: number) => tx({ id, date, amountPaise: rupees * 100, merchant: evil, source: 'email' });
    const s = buildSuggestions({
      today: '2026-12-10', subs: [], budgets: [], categories: CATS, usualByCatToday: null,
      txs: [t('a', '2026-12-08', 500), t('b', '2026-12-09', 500), t('c', '2026-11-01', 100), t('d', '2026-11-02', 100), t('e', '2026-11-03', 100), t('f', '2026-12-09', 5000)],
    });
    expect(s.length).toBeGreaterThan(0);
    for (const x of s) {
      expect(x.title).not.toMatch(/[\u0000-\u001f]/);
      expect(x.body).not.toMatch(/[\u0000-\u001f]/);
      expect(x.title).not.toContain('x'.repeat(41));
    }
  });
});

describe('recap renewed uses the actual charge', () => {
  it('takes the counted amount of the charge on last_charged_on; falls back to the sub amount', () => {
    const sub = {
      id: 's1', merchantKey: 'netflix', name: 'Netflix', amountPaise: 64900, cycle: 'monthly' as const, nextRenewal: '2027-01-02',
      lastChargedOn: '2026-12-02', previousAmountPaise: null, trialEndsOn: null, status: 'confirmed' as const,
    };
    const charge = tx({ date: '2026-12-02', amountPaise: 49900, merchant: 'NETFLIX', source: 'email' });
    expect(weeklyRecap([charge], CATS, [sub], '2026-11-30', null).renewed).toEqual([{ name: 'Netflix', paise: 49900 }]);
    expect(weeklyRecap([], CATS, [sub], '2026-11-30', null).renewed).toEqual([{ name: 'Netflix', paise: 64900 }]);
  });
});

describe('stored recaps are snapshots', () => {
  it('the detail page line names the IST date the recap was written', async () => {
    const { recapSnapshotNote } = await import('@/lib/recap/snapshot');
    expect(recapSnapshotNote('2026-12-07T20:00:00.000Z')).toBe("Figures as of 8 Dec 2026; later refunds aren't reflected.");
    expect(recapSnapshotNote('not a date')).toBe("Figures as of when this recap was written; later refunds aren't reflected.");
  });
});
