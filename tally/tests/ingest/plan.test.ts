import { describe, it, expect } from 'vitest';
import { planIngest, type IngestAction } from '@/lib/ingest/plan';
import { validateExtraction } from '@/lib/ingest/extract';
import type { Extraction, RawEmail } from '@/lib/ingest/types';
import type { Category, Tx } from '@/lib/money/types';
import { spentInMonth } from '@/lib/money/totals';
import { tx } from '../money/fixtures';
import { loadFixtures } from '../fixtures/emails';

const cat = (id: string, name: string, sort: number, isSystem = false, kind: 'spend' | 'income' = 'spend'): Category => ({ id, name, kind, sort, isSystem });
const CATS: Category[] = [
  cat('c-food', 'Food delivery', 1),
  cat('c-groc', 'Groceries', 2),
  cat('c-shop', 'Shopping', 3),
  cat('c-bills', 'Bills', 4),
  cat('c-people', 'People', 5),
  cat('c-other', 'Other', 6, true),
  cat('c-income', 'Income', 7, true, 'income'),
];
const NAMES = CATS.map((c) => c.name);

const X: Extraction = {
  is_money_event: true, kind: 'debit', amount_rupees: 250, date: '2026-12-05', merchant: 'Zepto',
  category: 'Groceries', payment_method: null, last4: null, order_ref: null, to_person: false,
  recurring: false, cycle: 'none', next_renewal: null, trial_ends: null, confidence: 'high',
};
const mail = (date: string): RawEmail => ({ gmailId: 'g', from: 'a@b.c', subject: 's', date, text: '', html: null });

function plan(x: Partial<Extraction>, existing: Tx[] = [], ruleCategoryId: string | null = null): IngestAction {
  const full = { ...X, ...x };
  const email = mail(full.date ?? '2026-12-05');
  const v = validateExtraction(full, email, NAMES);
  return planIngest({ x: full, v: v.ok ? v : undefined, email, existing, ruleCategoryId, categories: CATS });
}

describe('dedup', () => {
  it('alert then receipt -> link (and carries the order ref)', () => {
    const existing = [tx({ id: 'alert', date: '2026-10-12', amountPaise: 48600, merchant: 'Swiggy', source: 'email' })];
    const r = plan({ kind: 'receipt', amount_rupees: 486, date: '2026-10-12', merchant: 'Swiggy', order_ref: 'SW-1' }, existing);
    expect(r).toMatchObject({ type: 'link', txId: 'alert', orderRef: 'SW-1' });
  });
  it('receipt then alert -> link, no order ref to fill', () => {
    const existing = [tx({ id: 'rcpt', date: '2026-10-12', amountPaise: 48600, merchant: 'Swiggy', orderRef: 'SW-1' })];
    const r = plan({ kind: 'debit', amount_rupees: 486, date: '2026-10-13', merchant: 'SWIGGY', order_ref: null }, existing);
    expect(r).toMatchObject({ type: 'link', txId: 'rcpt' });
  });
  it('quick add Zepto + bank alert next day with a longer merchant name -> link', () => {
    const existing = [tx({ id: 'q', date: '2026-12-04', amountPaise: 25000, merchant: 'Zepto', source: 'quick' })];
    expect(plan({ merchant: 'ZEPTO MARKETPLACE', date: '2026-12-05' }, existing)).toMatchObject({ type: 'link', txId: 'q' });
  });
  it('fills a blank/Unknown existing merchant', () => {
    const existing = [tx({ id: 'q', date: '2026-12-05', amountPaise: 25000, merchant: 'Unknown' })];
    expect(plan({}, existing)).toMatchObject({ type: 'link', txId: 'q', mergeMerchant: 'Zepto' });
  });
  it('same amount within 2 days but different merchant -> insert needs_check', () => {
    const existing = [tx({ id: 'u', date: '2026-12-04', amountPaise: 25000, merchant: 'Uber' })];
    const r = plan({ merchant: 'Swiggy' }, existing);
    expect(r.type).toBe('insert');
    if (r.type === 'insert') expect(r.row.needs_check).toBe(true);
  });
  it('two candidates -> insert needs_check', () => {
    const existing = [
      tx({ id: 'a', date: '2026-12-04', amountPaise: 25000, merchant: 'Zepto' }),
      tx({ id: 'b', date: '2026-12-06', amountPaise: 25000, merchant: 'Zepto' }),
    ];
    const r = plan({}, existing);
    expect(r.type).toBe('insert');
    if (r.type === 'insert') expect(r.row.needs_check).toBe(true);
  });
  it('ignores 3-day gaps, other amounts and income rows', () => {
    const existing = [
      tx({ date: '2026-12-02', amountPaise: 25000, merchant: 'Zepto' }),
      tx({ date: '2026-12-05', amountPaise: 25100, merchant: 'Zepto' }),
      tx({ date: '2026-12-05', amountPaise: 25000, merchant: 'Zepto', kind: 'income' }),
    ];
    const r = plan({}, existing);
    expect(r.type).toBe('insert');
    if (r.type === 'insert') expect(r.row.needs_check).toBe(false);
  });
  it('a refunded original is a link-only candidate: a second email links, never re-adds the spend', () => {
    const existing = [
      tx({ id: 'ref', date: '2026-12-05', amountPaise: 25000, merchant: 'Zepto', status: 'refunded' }),
      tx({ id: 'r', date: '2026-12-07', amountPaise: 25000, countedPaise: 0, kind: 'refund', merchant: 'Zepto', refundOf: 'ref' }),
    ];
    expect(plan({}, existing)).toMatchObject({ type: 'link', txId: 'ref' });
  });
});

describe('one order, several emails', () => {
  it('the same order number links even 4 days later, marked exact', () => {
    const existing = [tx({ id: 'placed', date: '2026-09-18', amountPaise: 103800, merchant: 'Tata 1mg', orderRef: 'PO26026544665383' })];
    const r = plan({ kind: 'receipt', amount_rupees: 1038, date: '2026-09-22', merchant: 'Tata 1mg', order_ref: 'PO26026544665383' }, existing);
    expect(r).toMatchObject({ type: 'link', txId: 'placed', exact: true });
  });
  it('a different order number at the same shop and amount is a new purchase', () => {
    const existing = [tx({ id: 'placed', date: '2026-09-18', amountPaise: 103800, merchant: 'Tata 1mg', orderRef: 'PO-1' })];
    const r = plan({ kind: 'receipt', amount_rupees: 1038, date: '2026-09-22', merchant: 'Tata 1mg', order_ref: 'PO-2' }, existing);
    expect(r).toMatchObject({ type: 'insert' });
  });
  it('the same order number over 30 days apart is not linked by number', () => {
    const existing = [tx({ id: 'old', date: '2026-08-01', amountPaise: 103800, merchant: 'Tata 1mg', orderRef: 'PO-1' })];
    const r = plan({ kind: 'receipt', amount_rupees: 1038, date: '2026-09-22', merchant: 'Tata 1mg', order_ref: 'PO-1' }, existing);
    expect(r).toMatchObject({ type: 'insert' });
  });
});

describe('dedup refinements', () => {
  it('different order refs are different purchases', () => {
    const existing = [tx({ id: 'r1', date: '2026-12-04', amountPaise: 12000, merchant: 'Rapido', orderRef: 'R-1' })];
    const r = plan({ kind: 'receipt', amount_rupees: 120, merchant: 'Rapido', order_ref: 'R-2', date: '2026-12-05' }, existing);
    expect(r.type).toBe('insert');
    if (r.type === 'insert') expect(r.row.needs_check).toBe(false);
  });
  it('an unrelated same-amount row from another merchant does not block a link', () => {
    const existing = [
      tx({ id: 'sw', date: '2026-12-04', amountPaise: 12000, merchant: 'Swiggy' }),
      tx({ id: 'rp', date: '2026-12-05', amountPaise: 12000, merchant: 'Rapido' }),
    ];
    expect(plan({ merchant: 'Rapido', amount_rupees: 120, date: '2026-12-05' }, existing)).toMatchObject({ type: 'link', txId: 'rp' });
  });
  it('blank merchant on the new side is never wildcard-linked', () => {
    const existing = [tx({ id: 'q', date: '2026-12-05', amountPaise: 25000, merchant: 'Zepto' })];
    const r = plan({ merchant: null }, existing);
    expect(r.type).toBe('insert');
    if (r.type === 'insert') expect(r.row.needs_check).toBe(true);
    const r2 = plan({ merchant: null }, []);
    if (r2.type === 'insert') expect(r2.row.needs_check).toBe(true); // Merchant missing from validation
    else throw new Error('expected insert');
  });
  it('hint amount uses validation bounds', () => {
    const big = plan({ kind: 'renewal_reminder', amount_rupees: 1e9, merchant: 'Spotify' });
    expect(big).toMatchObject({ type: 'hint', hint: { amountPaise: 0 } });
    const neg = plan({ kind: 'renewal_reminder', amount_rupees: -5, merchant: 'Spotify' });
    expect(neg).toMatchObject({ type: 'hint', hint: { amountPaise: 0 } });
  });
  it('a spend-category merchant rule is ignored for income', () => {
    const r = plan({ kind: 'credit', amount_rupees: 1000, merchant: 'Acme', category: null }, [], 'c-bills');
    expect(r).toMatchObject({ row: { kind: 'income', category_id: 'c-income' } });
  });
});

describe('duplicate refund and cashback emails', () => {
  it('spend dedup links are not flagged', () => {
    const existing = [tx({ id: 'q', date: '2026-12-04', amountPaise: 25000, merchant: 'Zepto' })];
    const r = plan({ merchant: 'Zepto' }, existing);
    expect(r).toMatchObject({ type: 'link', txId: 'q' });
    expect(r).not.toHaveProperty('needsCheck');
  });
  it('refund email + bank alert for the same refund -> second is link, original drops once', () => {
    const orig = tx({ id: 'myn', date: '2026-12-10', amountPaise: 199900, merchant: 'Myntra' });
    const first = plan({ kind: 'refund', amount_rupees: 400, date: '2026-12-15', merchant: 'Myntra' }, [orig]);
    if (first.type !== 'refund') throw new Error('expected refund');
    const afterOrig = { ...orig, countedPaise: first.update!.counted_paise! };
    const refundRow = tx({ id: 'rf', date: '2026-12-15', kind: 'refund', amountPaise: 40000, countedPaise: 0, merchant: 'Myntra' });
    const second = plan({ kind: 'refund', amount_rupees: 400, date: '2026-12-16', merchant: 'MYNTRA DESIGNS' }, [afterOrig, refundRow]);
    expect(second).toMatchObject({ type: 'link', txId: 'rf', needsCheck: true, checkReason: 'Could be a second email about the same refund' });
  });
  it('two untied cashback emails, same amount +-1 day -> second is link', () => {
    const cb = tx({ id: 'cb', date: '2026-12-09', kind: 'cashback', amountPaise: 5000, countedPaise: 5000, merchant: 'PhonePe' });
    expect(plan({ kind: 'cashback', amount_rupees: 50, merchant: 'PhonePe', order_ref: null, date: '2026-12-10' }, [cb])).toMatchObject({ type: 'link', txId: 'cb', needsCheck: true, checkReason: 'Could be a second email about the same refund' });
  });
  it('same-kind row with an equal order ref links even if merchants differ', () => {
    const cb = tx({ id: 'cb', date: '2026-12-06', kind: 'cashback', amountPaise: 2500, countedPaise: 0, merchant: 'Paytm', orderRef: 'P-1' });
    const orig = tx({ id: 'jio', date: '2026-12-05', amountPaise: 74900, countedPaise: 72400, merchant: 'Jio', orderRef: 'P-1' });
    expect(plan({ kind: 'cashback', amount_rupees: 25, merchant: 'Paytm Wallet', order_ref: 'P-1', date: '2026-12-06' }, [orig, cb])).toMatchObject({ type: 'link', txId: 'cb', needsCheck: true, checkReason: 'Could be a second email about the same refund' });
  });
});

describe('refunds and cashback', () => {
  it('Amazon full refund in January for a December order', () => {
    const orig = tx({ id: 'amz', date: '2026-12-20', amountPaise: 249900, merchant: 'Amazon', orderRef: 'O-1', categoryId: 'c-shop' });
    const r = plan({ kind: 'refund', amount_rupees: 2499, date: '2027-01-04', merchant: 'Amazon', order_ref: 'O-1' }, [orig]);
    expect(r.type).toBe('refund');
    if (r.type !== 'refund') return;
    expect(r.update).toEqual({ id: 'amz', status: 'refunded' });
    expect(r.insert).toMatchObject({ kind: 'refund', refund_of: 'amz', counted_paise: 0, amount_paise: 249900, category_id: 'c-shop' });
    const after: Tx[] = [{ ...orig, status: 'refunded' }];
    expect(spentInMonth([orig], { year: 2026, month: 12 })).toBe(249900);
    expect(spentInMonth(after, { year: 2026, month: 12 })).toBe(0);
    expect(spentInMonth(after, { year: 2027, month: 1 })).toBe(0);
  });
  it('Myntra partial refund 400 of 1999 -> counted 159900', () => {
    const orig = tx({ id: 'myn', date: '2026-12-10', amountPaise: 199900, merchant: 'Myntra' });
    const r = plan({ kind: 'refund', amount_rupees: 400, date: '2026-12-15', merchant: 'Myntra' }, [orig]);
    expect(r).toMatchObject({ type: 'refund', update: { id: 'myn', counted_paise: 159900 } });
  });
  it('unmatched refund -> standalone refund row needs_check, spend unchanged', () => {
    const orig = tx({ date: '2026-12-10', amountPaise: 10000, merchant: 'Other shop' });
    const r = plan({ kind: 'refund', amount_rupees: 400, date: '2026-12-15', merchant: 'Myntra' }, [orig]);
    expect(r.type).toBe('insert');
    if (r.type !== 'insert') return;
    expect(r.row).toMatchObject({ kind: 'refund', needs_check: true, counted_paise: 0, refund_of: null });
    expect(spentInMonth([orig, tx({ date: '2026-12-15', kind: 'refund', amountPaise: 40000, countedPaise: 0 })], { year: 2026, month: 12 })).toBe(10000);
  });
  it('refund bigger than the original with no order ref is not matched; refund before purchase is not matched', () => {
    const orig = tx({ date: '2026-12-10', amountPaise: 10000, merchant: 'Myntra' });
    expect(plan({ kind: 'refund', amount_rupees: 500, date: '2026-12-15', merchant: 'Myntra' }, [orig]).type).toBe('insert');
    expect(plan({ kind: 'refund', amount_rupees: 50, date: '2026-12-09', merchant: 'Myntra' }, [orig]).type).toBe('insert');
  });
  it('prefers the most recent, exact-amount original', () => {
    const a = tx({ id: 'old', date: '2026-12-01', amountPaise: 30000, merchant: 'Myntra' });
    const b = tx({ id: 'new', date: '2026-12-08', amountPaise: 50000, merchant: 'Myntra' });
    const c = tx({ id: 'exact', date: '2026-12-03', amountPaise: 30000, merchant: 'Myntra' });
    const r = plan({ kind: 'refund', amount_rupees: 300, date: '2026-12-15', merchant: 'Myntra' }, [a, b, c]);
    expect(r).toMatchObject({ type: 'refund', update: { id: 'exact', status: 'refunded' } });
    const r2 = plan({ kind: 'refund', amount_rupees: 100, date: '2026-12-15', merchant: 'Myntra' }, [a, b, c]);
    expect(r2).toMatchObject({ type: 'refund', update: { id: 'new', counted_paise: 40000 } });
  });
  it('order-tied cashback Rs 50 reduces the original by 5000', () => {
    const orig = tx({ id: 'jio', date: '2026-12-05', amountPaise: 74900, merchant: 'Jio', orderRef: 'P-1' });
    const r = plan({ kind: 'cashback', amount_rupees: 50, merchant: 'Paytm', order_ref: 'P-1', date: '2026-12-06' }, [orig]);
    expect(r.type).toBe('refund');
    if (r.type !== 'refund') return;
    expect(r.update).toEqual({ id: 'jio', counted_paise: 69900 });
    expect(r.insert).toMatchObject({ kind: 'cashback', counted_paise: 0, refund_of: 'jio' });
  });
  it('untied cashback Rs 50 inserts a cashback row that cuts the month total', () => {
    const spend = tx({ date: '2026-12-02', amountPaise: 100000 });
    const r = plan({ kind: 'cashback', amount_rupees: 50, merchant: 'PhonePe', order_ref: null, date: '2026-12-09' }, [spend]);
    expect(r.type).toBe('insert');
    if (r.type !== 'insert') return;
    expect(r.row).toMatchObject({ kind: 'cashback', counted_paise: 5000, category_id: 'c-other' });
    const row = tx({ date: '2026-12-09', kind: 'cashback', amountPaise: 5000, countedPaise: 5000 });
    expect(spentInMonth([spend, row], { year: 2026, month: 12 })).toBe(95000);
  });
});

describe('kinds and categories', () => {
  it('card bill -> transfer, Other, counted 0', () => {
    const r = plan({ kind: 'transfer', amount_rupees: 18450, merchant: 'HDFC Bank', category: null });
    expect(r).toMatchObject({ type: 'insert', row: { kind: 'transfer', counted_paise: 0, category_id: 'c-other', amount_paise: 1845000 } });
  });
  it('UPI to person -> People spend', () => {
    const r = plan({ to_person: true, merchant: 'Rahul', category: null });
    expect(r).toMatchObject({ type: 'insert', row: { kind: 'spend', category_id: 'c-people' } });
  });
  it('credit -> income in Income', () => {
    const r = plan({ kind: 'credit', amount_rupees: 120000, merchant: 'Acme', category: null });
    expect(r).toMatchObject({ type: 'insert', row: { kind: 'income', category_id: 'c-income', counted_paise: 12000000 } });
  });
  it('merchant rule beats the AI category; AI beats Other; unknown AI category -> Other + needs_check', () => {
    expect(plan({ category: 'Groceries' }, [], 'c-bills')).toMatchObject({ row: { category_id: 'c-bills' } });
    expect(plan({ category: 'Groceries' })).toMatchObject({ row: { category_id: 'c-groc', needs_check: false } });
    expect(plan({ category: 'Crypto' })).toMatchObject({ row: { category_id: 'c-other', needs_check: true } });
  });
  it('row has DB fields', () => {
    expect(plan({ order_ref: 'Z1' })).toEqual({
      type: 'insert',
      row: {
        occurred_on: '2026-12-05', amount_paise: 25000, counted_paise: 25000, kind: 'spend', status: 'active',
        merchant: 'Zepto', merchant_key: 'zepto', category_id: 'c-groc', source: 'email', needs_check: false,
        order_ref: 'Z1', refund_of: null, confidence: 'high', check_reason: null, has_alert: true, has_receipt: false,
      },
    });
  });
  it('newsletter / none / non-money -> skip', () => {
    expect(plan({ kind: 'none', is_money_event: false, amount_rupees: null })).toEqual({ type: 'skip' });
    expect(plan({ kind: 'debit', is_money_event: false })).toEqual({ type: 'skip' });
  });
  it('trial reminder / renewal reminder -> hint, even without an amount', () => {
    const r = plan({ kind: 'renewal_reminder', merchant: 'Spotify', amount_rupees: 119, cycle: 'monthly', next_renewal: '2026-11-27' });
    expect(r).toEqual({ type: 'hint', hint: { merchantKey: 'spotify', merchant: 'Spotify', amountPaise: 11900, cycle: 'monthly', nextRenewal: '2026-11-27', trialEnds: null } });
    const t = plan({ kind: 'trial_start', is_money_event: false, merchant: 'Spotify', amount_rupees: null, trial_ends: '2026-12-20' });
    expect(t).toMatchObject({ type: 'hint', hint: { amountPaise: 0, trialEnds: '2026-12-20' } });
  });
  it('throws when a transaction kind has no validated extraction', () => {
    expect(() => planIngest({ x: X, email: mail('2026-12-05'), existing: [], ruleCategoryId: null, categories: CATS })).toThrow();
  });
});

describe('fixture pairs', () => {
  const f = loadFixtures();
  const run = (id: string, existing: Tx[]) => {
    const { raw, expected } = f.find((x) => x.raw.gmailId === id)!;
    const v = validateExtraction(expected, raw, NAMES);
    return planIngest({ x: expected, v: v.ok ? v : undefined, email: raw, existing, ruleCategoryId: null, categories: CATS });
  };
  it('Swiggy alert then receipt links', () => {
    const a = run('fx-0001', []);
    expect(a.type).toBe('insert');
    if (a.type !== 'insert') return;
    const existing = [tx({ id: 'sw', date: a.row.occurred_on, amountPaise: a.row.amount_paise, merchant: a.row.merchant })];
    expect(run('fx-0002', existing)).toMatchObject({ type: 'link', txId: 'sw', orderRef: 'SW-84213907' });
  });
  it('Myntra partial refund from fixtures: 3298 - 1099 = 2199', () => {
    const o = run('fx-0007', []);
    if (o.type !== 'insert') throw new Error('expected insert');
    const orig = tx({ id: 'm', date: o.row.occurred_on, amountPaise: o.row.amount_paise, merchant: o.row.merchant, orderRef: o.row.order_ref });
    expect(run('fx-0008', [orig])).toMatchObject({ type: 'refund', update: { id: 'm', counted_paise: 219900 } });
  });
  it('Amazon fixture refund is full; Paytm cashback ties to the Jio order', () => {
    const am = run('fx-0005', []);
    if (am.type !== 'insert') throw new Error('expected insert');
    const orig = tx({ id: 'a', date: am.row.occurred_on, amountPaise: am.row.amount_paise, merchant: am.row.merchant, orderRef: am.row.order_ref });
    expect(run('fx-0006', [orig])).toMatchObject({ type: 'refund', update: { id: 'a', status: 'refunded' } });
    const pt = run('fx-0009', []);
    if (pt.type !== 'insert') throw new Error('expected insert');
    const jio = tx({ id: 'j', date: pt.row.occurred_on, amountPaise: pt.row.amount_paise, merchant: pt.row.merchant, orderRef: pt.row.order_ref });
    expect(run('fx-0010', [jio])).toMatchObject({ type: 'refund', update: { id: 'j', counted_paise: 74900 - 2500 } });
  });
  it('untied cashback, card bill, UPI person, salary, trial, newsletter, OTP', () => {
    expect(run('fx-0011', [])).toMatchObject({ type: 'insert', row: { kind: 'cashback', counted_paise: 5000 } });
    expect(run('fx-0012', [])).toMatchObject({ type: 'insert', row: { kind: 'transfer' } });
    expect(run('fx-0003', [])).toMatchObject({ type: 'insert', row: { kind: 'spend', category_id: 'c-people' } });
    expect(run('fx-0013', [])).toMatchObject({ type: 'insert', row: { kind: 'income' } });
    expect(run('fx-0015', []).type).toBe('hint');
    expect(run('fx-0016', [])).toEqual({ type: 'skip' });
    expect(run('fx-0017', [])).toEqual({ type: 'skip' });
  });
});

describe('payments to or from your own account', () => {
  const own = (x: Partial<Extraction>) => {
    const full = { ...X, ...x };
    const email = mail(full.date ?? '2026-12-05');
    const v = validateExtraction(full, email, NAMES);
    return planIngest({ x: full, v: v.ok ? v : undefined, email, existing: [], ruleCategoryId: null, categories: CATS, ownAccount: true });
  };
  it('a new spend or income is saved as a transfer that counts as neither', () => {
    expect(own({ kind: 'debit', merchant: 'Asha Verma' })).toMatchObject({
      type: 'insert', row: { kind: 'transfer', counted_paise: 0, transfer_side: 'out', needs_check: false },
    });
    expect(own({ kind: 'credit', merchant: 'Asha Verma' })).toMatchObject({
      type: 'insert', row: { kind: 'transfer', counted_paise: 0, transfer_side: 'in' },
    });
  });
  it('leaves refunds alone', () => {
    expect(own({ kind: 'refund', merchant: 'Asha Verma' })).toMatchObject({ type: 'insert', row: { kind: 'refund' } });
  });
});

describe('every flag says why', () => {
  it('a different shop with the same amount within 2 days', () => {
    const existing = [tx({ id: 'a', date: '2026-12-05', amountPaise: 25000, merchant: 'Blinkit' })];
    expect(plan({ merchant: 'Zepto' }, existing)).toMatchObject({
      type: 'insert', row: { needs_check: true, check_reason: 'Same amount at a different shop within 2 days' },
    });
  });
  it('two possible matches', () => {
    const existing = [
      tx({ id: 'a', date: '2026-12-05', amountPaise: 25000, merchant: 'Zepto' }),
      tx({ id: 'b', date: '2026-12-04', amountPaise: 25000, merchant: 'Zepto' }),
    ];
    expect(plan({}, existing)).toMatchObject({ row: { check_reason: 'Several entries could be this one' } });
  });
  it('no shop name and an entry of the same amount', () => {
    const existing = [tx({ id: 'a', date: '2026-12-05', amountPaise: 25000, merchant: 'Zepto' })];
    expect(plan({ merchant: null }, existing)).toMatchObject({
      row: { check_reason: 'The email does not say who was paid; Same amount as another entry, and no shop name to tell them apart' },
    });
  });
  it('the AI\'s own doubt, and nothing when there is no flag', () => {
    expect(plan({ confidence: 'low' })).toMatchObject({ row: { needs_check: true, check_reason: 'The email was hard to read' } });
    expect(plan({})).toMatchObject({ row: { needs_check: false, check_reason: null } });
  });
  it('a refund with no purchase to match', () => {
    expect(plan({ kind: 'refund', merchant: 'Myntra', order_ref: null })).toMatchObject({
      row: { kind: 'refund', check_reason: 'Refund with no matching purchase' },
    });
  });
});

describe('one payment, one entry: the bank alert and the shop receipt', () => {
  const alertRow = (p: Partial<Tx> & { date: string }) => tx({ source: 'email', hasAlert: true, hasReceipt: false, categoryId: 'c-other', ...p });
  const receiptRow = (p: Partial<Tx> & { date: string }) => tx({ source: 'email', hasAlert: false, hasReceipt: true, ...p });

  it("a receipt joins the alert within ₹1 and 2 days, whatever the bank called the shop, and names it", () => {
    const existing = [alertRow({ id: 'a', date: '2026-12-04', amountPaise: 28400, merchant: 'UPI-ZOMATO-ORDER' })];
    expect(plan({ kind: 'receipt', amount_rupees: 284.36, merchant: 'Zomato', category: 'Food delivery', date: '2026-12-05' }, existing)).toMatchObject({
      type: 'link', txId: 'a', role: 'receipt', crossRole: true, receipt: { merchant: 'Zomato', categoryId: 'c-food' },
    });
  });
  it('an alert joins a receipt-only row and its amount wins', () => {
    const existing = [receiptRow({ id: 'r', date: '2026-12-05', amountPaise: 28436, merchant: 'Zomato' })];
    expect(plan({ kind: 'debit', amount_rupees: 284, merchant: 'ZOMATO LTD', payment_method: 'HDFC credit card ••9999', date: '2026-12-06' }, existing)).toMatchObject({
      type: 'link', txId: 'r', role: 'alert', crossRole: true, confirm: { amountPaise: 28400, paymentMethod: 'HDFC credit card ••9999' },
    });
  });
  it('more than ₹1 apart, or more than 2 days apart, are different payments', () => {
    expect(plan({ kind: 'receipt', amount_rupees: 286, merchant: 'Zomato', date: '2026-12-05' }, [alertRow({ id: 'a', date: '2026-12-05', amountPaise: 28400, merchant: 'X' })]))
      .toMatchObject({ type: 'insert', row: { has_alert: false, has_receipt: true } });
    expect(plan({ kind: 'receipt', amount_rupees: 284, merchant: 'Zomato', date: '2026-12-08' }, [alertRow({ id: 'a', date: '2026-12-05', amountPaise: 28400, merchant: 'X' })]))
      .toMatchObject({ type: 'insert' });
  });
  it('a receipt with no alert counts, marked as having no payment alert', () => {
    expect(plan({ kind: 'receipt', merchant: 'Myntra', category: 'Shopping' })).toMatchObject({
      type: 'insert', row: { kind: 'spend', counted_paise: 25000, has_alert: false, has_receipt: true },
    });
  });
  it('the closest amount wins; an exact tie is flagged, not guessed', () => {
    const near = alertRow({ id: 'near', date: '2026-12-05', amountPaise: 25000, merchant: 'X' });
    const far = alertRow({ id: 'far', date: '2026-12-05', amountPaise: 25080, merchant: 'Y' });
    expect(plan({ kind: 'receipt', merchant: 'Zepto' }, [far, near])).toMatchObject({ type: 'link', txId: 'near' });
    const twin = alertRow({ id: 'twin', date: '2026-12-05', amountPaise: 25000, merchant: 'Z' });
    expect(plan({ kind: 'receipt', merchant: 'Zepto' }, [near, twin])).toMatchObject({ type: 'insert', row: { needs_check: true, check_reason: 'Several entries could be this one' } });
  });
  it('never joins a payment to a person, a hand-typed row, or an alert that already has its receipt', () => {
    const person = alertRow({ id: 'p', date: '2026-12-05', amountPaise: 25000, merchant: 'A Friend', categoryId: 'c-people' });
    const typed = tx({ id: 'q', date: '2026-12-05', amountPaise: 25000, merchant: 'Lunch', source: 'quick' });
    const done = alertRow({ id: 'd', date: '2026-12-05', amountPaise: 25000, merchant: 'Myntra', hasReceipt: true });
    const r = plan({ kind: 'receipt', merchant: 'Zepto' }, [person, typed, done]);
    expect(r).not.toMatchObject({ crossRole: true });
  });
  it('two bank alerts of the same amount at different shops stay two payments', () => {
    const r = plan({ kind: 'debit', merchant: 'Blinkit' }, [alertRow({ id: 'a', date: '2026-12-05', amountPaise: 25000, merchant: 'Zepto' })]);
    expect(r).toMatchObject({ type: 'insert', row: { has_alert: true } });
  });
  it('an ATM withdrawal is cash out, never spending', () => {
    expect(plan({ kind: 'cash_withdrawal', merchant: null, amount_rupees: 2000 })).toMatchObject({
      type: 'insert', row: { kind: 'cash_out', counted_paise: 0, merchant: 'ATM', needs_check: false, check_reason: null },
    });
  });
});
