import { describe, expect, it } from 'vitest';
import { normaliseRefs } from '@/lib/ingest/refs';
import { planIngest, type IngestAction } from '@/lib/ingest/plan';
import { validateExtraction } from '@/lib/ingest/extract';
import { parseGmailMessage } from '@/lib/ingest/gmail';
import { monthlyRecap, weeklyRecap } from '@/lib/recap/build';
import type { Extraction, RawEmail } from '@/lib/ingest/types';
import type { Category, Tx } from '@/lib/money/types';
import type { SubRow } from '@/lib/suggest/rules';
import { tx } from '../money/fixtures';

const CATS: Category[] = [
  { id: 'c-food', name: 'Food delivery', kind: 'spend', sort: 1, isSystem: false },
  { id: 'c-other', name: 'Other', kind: 'spend', sort: 6, isSystem: true },
  { id: 'c-income', name: 'Income', kind: 'income', sort: 7, isSystem: true },
];
const X: Extraction = {
  is_money_event: true, kind: 'debit', amount_rupees: 486, date: '2026-12-03', merchant: 'Swiggy',
  category: 'Food delivery', payment_method: null, last4: null, order_ref: null, to_person: false,
  recurring: false, cycle: 'none', next_renewal: null, trial_ends: null, confidence: 'high',
};
const mail = (date: string): RawEmail => ({ gmailId: 'g', from: 'a@b.c', subject: 's', date, text: '', html: null });
function plan(x: Partial<Extraction>, existing: Tx[], upi: string | null = null): IngestAction {
  const full = { ...X, ...x };
  const email = mail(full.date!);
  const v = validateExtraction(full, email, CATS.map((c) => c.name));
  return planIngest({ x: full, v: v.ok ? v : undefined, email, existing, ruleCategoryId: null, categories: CATS, upiRef: upi });
}

// O1 ordered on 1 Dec (order SW-1), cancelled and refunded on 2 Dec.
const original = (over: Partial<Tx> = {}) => tx({ id: 'o1', date: '2026-12-01', amountPaise: 48600, merchant: 'Swiggy', status: 'refunded', orderRef: 'SW-1', ...over });
const refundRow = tx({ id: 'rf', date: '2026-12-02', amountPaise: 48600, countedPaise: 0, kind: 'refund', merchant: 'Swiggy', refundOf: 'o1' });

describe('O1: a re-order after a refund is never swallowed', () => {
  it('(a) receipt only for the re-order (new order ref) -> its own spend', () => {
    const r = plan({ kind: 'receipt', order_ref: 'SW-2', date: '2026-12-03' }, [original(), refundRow]);
    expect(r).toMatchObject({ type: 'insert', row: { kind: 'spend', counted_paise: 48600, needs_check: false } });
  });
  it('(b) bank alert / SMS only, dated after the refund -> its own spend', () => {
    expect(plan({ date: '2026-12-03' }, [original(), refundRow])).toMatchObject({ type: 'insert', row: { kind: 'spend', needs_check: false } });
    expect(plan({ date: '2026-12-03' }, [original(), refundRow], '634500000009')).toMatchObject({ type: 'insert', row: { kind: 'spend' } });
  });
  it('(c) both: the receipt inserts, then the alert links to the new active row', () => {
    const reorder = tx({ id: 'o2', date: '2026-12-03', amountPaise: 48600, merchant: 'Swiggy', orderRef: 'SW-2' });
    expect(plan({ date: '2026-12-03' }, [original(), refundRow, reorder])).toMatchObject({ type: 'link', txId: 'o2' });
  });
  it('a late bank alert for the original (dated before the refund) still links to the refunded row', () => {
    expect(plan({ date: '2026-12-01' }, [original(), refundRow])).toMatchObject({ type: 'link', txId: 'o1' });
  });
  it('an exact ref match links to the refunded row whatever the date', () => {
    expect(plan({ kind: 'receipt', order_ref: 'SW-1', date: '2026-12-03' }, [original(), refundRow])).toMatchObject({ type: 'link', txId: 'o1', exact: true });
    const o = original({ orderRef: null, upiRef: '634500000001' });
    expect(plan({ date: '2026-12-03' }, [o, refundRow], '634500000001')).toMatchObject({ type: 'link', txId: 'o1', exact: true });
  });
  it('N1: O1 refunded + O2 active + an O2 bank alert -> links to O2', () => {
    const o2 = tx({ id: 'o2', date: '2026-12-02', amountPaise: 48600, merchant: 'Swiggy' });
    expect(plan({ date: '2026-12-02' }, [original(), refundRow, o2])).toMatchObject({ type: 'link', txId: 'o2' });
  });
  it('a transfer row is still a link-only candidate, but only when no active spend matches', () => {
    const tr = tx({ id: 'tr', date: '2026-12-03', amountPaise: 48600, countedPaise: 0, kind: 'transfer', merchant: 'Swiggy' });
    expect(plan({ date: '2026-12-03' }, [tr])).toMatchObject({ type: 'link', txId: 'tr' });
    const act = tx({ id: 'act', date: '2026-12-03', amountPaise: 48600, merchant: 'Swiggy' });
    expect(plan({ date: '2026-12-03' }, [tr, act])).toMatchObject({ type: 'link', txId: 'act' });
  });
});

describe('N2: a bare number moves to upi_ref only on a bank alert, only at 12 digits', () => {
  const bankFrom = 'HDFC Bank InstaAlerts <alerts@hdfcbank.net>';
  it('a merchant email keeps a 12-digit order number as its order ref', () => {
    const r = normaliseRefs({ ...X, order_ref: '123456789012' }, 'Payment successful for your Swiggy order 123456789012', null, 'Swiggy <noreply@swiggy.in>');
    expect(r).toEqual({ x: expect.objectContaining({ order_ref: '123456789012' }), upiRef: null });
  });
  it('a bank alert moves an exactly-12-digit bare ref to upi_ref', () => {
    expect(normaliseRefs({ ...X, order_ref: '634512345678' }, 'Rs 486 debited from A/c XX1234', null, bankFrom))
      .toEqual({ x: expect.objectContaining({ order_ref: null }), upiRef: '634512345678' });
  });
  it('a bank alert nulls other bare numbers without inventing a UPI ref', () => {
    expect(normaliseRefs({ ...X, order_ref: '4123456789' }, 'Rs 486 debited from A/c XX1234', null, bankFrom))
      .toEqual({ x: expect.objectContaining({ order_ref: null }), upiRef: null });
  });
  it('bank-alert wording counts even from an unknown sender', () => {
    expect(normaliseRefs({ ...X, order_ref: '634512345678' }, 'Rs 486 debited from a/c no 1234. RRN 634512345678', null, 'noreply@x.in').upiRef).toBe('634512345678');
  });
  it('an order ref equal to the labelled UPI ref still moves on any email', () => {
    expect(normaliseRefs({ ...X, order_ref: '634512345678' }, 'Paid. UPI Ref No 634512345678', null, 'Swiggy <noreply@swiggy.in>'))
      .toEqual({ x: expect.objectContaining({ order_ref: null }), upiRef: '634512345678' });
  });
});

describe('N4: Gmail internalDate is carried', () => {
  it('parseGmailMessage sets internalDate as an IST date', () => {
    const r = parseGmailMessage({
      id: 'm', internalDate: String(Date.parse('2026-12-09T20:00:00Z')),
      payload: { headers: [{ name: 'Date', value: 'Fri, 1 Jan 2027 10:00:00 +0000' }], mimeType: 'text/plain', body: { data: '' } },
    });
    expect(r.date).toBe('2027-01-01');
    expect(r.internalDate).toBe('2026-12-10');
  });
});

const sub = (over: Partial<SubRow> = {}): SubRow => ({
  id: 's1', merchantKey: 'netflix', name: 'Netflix', amountPaise: 64900, cycle: 'monthly', nextRenewal: '2027-01-02',
  lastChargedOn: '2026-12-02', previousAmountPaise: null, trialEndsOn: null, status: 'confirmed', ...over,
});

describe('N3 / X2: recap renewed uses the period\'s actual charges', () => {
  it('a fully refunded renewal is omitted', () => {
    const charge = tx({ date: '2026-12-02', amountPaise: 64900, merchant: 'Netflix', status: 'refunded' });
    expect(weeklyRecap([charge], CATS, [sub()], '2026-11-30', null).renewed).toEqual([]);
  });
  it('matches a longer merchant name with merchantKeysMatch', () => {
    const charge = tx({ date: '2026-12-02', amountPaise: 64900, countedPaise: 60000, merchant: 'NETFLIX.COM MUMBAI' });
    expect(weeklyRecap([charge], CATS, [sub()], '2026-11-30', null).renewed).toEqual([{ name: 'Netflix', paise: 60000 }]);
  });
  it('a catch-up recap for an older period lists the charge in that period even though lastChargedOn is later', () => {
    const nov = tx({ date: '2026-11-02', amountPaise: 64900, merchant: 'Netflix' });
    const dec = tx({ date: '2026-12-02', amountPaise: 64900, merchant: 'Netflix' });
    expect(monthlyRecap([nov, dec], CATS, [sub()], { year: 2026, month: 11 }, null).renewed).toEqual([{ name: 'Netflix', paise: 64900 }]);
    expect(weeklyRecap([nov, dec], CATS, [sub()], '2026-11-02', null).renewed).toEqual([{ name: 'Netflix', paise: 64900 }]);
  });
  it('an unrelated purchase from the same merchant at another amount is not a renewal', () => {
    const amazon = sub({ id: 's2', merchantKey: 'amazon', name: 'Prime', amountPaise: 29900, lastChargedOn: '2026-10-05' });
    const order = tx({ date: '2026-11-10', amountPaise: 249900, merchant: 'Amazon' });
    expect(monthlyRecap([order], CATS, [amazon], { year: 2026, month: 11 }, null).renewed).toEqual([]);
  });
  it('no charge rows at all: falls back to the sub amount when lastChargedOn is in the period', () => {
    expect(weeklyRecap([], CATS, [sub()], '2026-11-30', null).renewed).toEqual([{ name: 'Netflix', paise: 64900 }]);
  });
});

describe('Round 3: O1 gaps', () => {
  it('an alert-only re-order on the refund date is never swallowed: inserted with needs_check', () => {
    const r = plan({ date: '2026-12-02' }, [original(), refundRow]);
    expect(r).toMatchObject({ type: 'insert', row: { kind: 'spend', counted_paise: 48600, needs_check: true } });
  });
  it('an exact ref wins over an active candidate: the late O1 email links to refunded O1, O2 keeps its own alert', () => {
    const o1 = original({ orderRef: null, upiRef: '634500000001' });
    const o2 = tx({ id: 'o2', date: '2026-12-03', amountPaise: 48600, merchant: 'Swiggy', orderRef: 'SW-2' });
    expect(plan({ date: '2026-12-01' }, [o1, refundRow, o2], '634500000001')).toMatchObject({ type: 'link', txId: 'o1', exact: true });
    expect(plan({ date: '2026-12-03' }, [o1, refundRow, o2], '634500000002')).toMatchObject({ type: 'link', txId: 'o2', upiRef: '634500000002' });
  });
  it('a transfer row with the exact ref wins over a ref-less active spend of the same amount', () => {
    const tr = tx({ id: 'tr', date: '2026-12-03', amountPaise: 48600, countedPaise: 0, kind: 'transfer', merchant: 'Swiggy', upiRef: '634500000009' });
    const act = tx({ id: 'act', date: '2026-12-03', amountPaise: 48600, merchant: 'Swiggy' });
    expect(plan({ date: '2026-12-03' }, [act, tr], '634500000009')).toMatchObject({ type: 'link', txId: 'tr', exact: true });
  });
});
