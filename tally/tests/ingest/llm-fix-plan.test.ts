import { describe, expect, it } from 'vitest';
import { planIngest, type IngestAction } from '@/lib/ingest/plan';
import { validateExtraction } from '@/lib/ingest/extract';
import type { Extraction, RawEmail } from '@/lib/ingest/types';
import type { Category, Tx } from '@/lib/money/types';
import { tx } from '../money/fixtures';

const CATS: Category[] = [
  { id: 'c-food', name: 'Food delivery', kind: 'spend', sort: 1, isSystem: false },
  { id: 'c-other', name: 'Other', kind: 'spend', sort: 2, isSystem: true },
];
const X: Extraction = {
  is_money_event: true, kind: 'debit', amount_rupees: 486, date: '2026-10-14', merchant: 'Swiggy',
  category: 'Food delivery', payment_method: null, last4: null, order_ref: null, to_person: false,
  recurring: false, cycle: 'none', next_renewal: null, trial_ends: null, confidence: 'high',
};
function plan(x: Partial<Extraction>, existing: Tx[], upiRef: string | null = null): IngestAction {
  const full = { ...X, ...x };
  const email: RawEmail = { gmailId: 'g', from: 'a@b.c', subject: 's', date: full.date!, text: '', html: null };
  const v = validateExtraction(full, email, CATS.map((c) => c.name));
  return planIngest({ x: full, v: v.ok ? v : undefined, email, existing, ruleCategoryId: null, categories: CATS, upiRef });
}

// O1 bought 12 Oct (UPI ref U1), refunded 13 Oct; O2 a re-order of the same amount, still active.
const o1 = tx({ id: 'O1', date: '2026-10-12', amountPaise: 48600, merchant: 'Swiggy', status: 'refunded', upiRef: 'U1' });
const refund = tx({ id: 'R1', date: '2026-10-13', amountPaise: 48600, countedPaise: 0, kind: 'refund', merchant: 'Swiggy', refundOf: 'O1', orderRef: 'SW-9' });
const o2 = tx({ id: 'O2', date: '2026-10-13', amountPaise: 48600, merchant: 'Swiggy', orderRef: 'SW-10' });

describe('I2: exact UPI ref links regardless of merchant naming', () => {
  it('late bank alert "UPI-SWIGGY" with U1 -> links O1, never the active O2', () => {
    expect(plan({ merchant: 'UPI-SWIGGY' }, [o1, refund, o2], 'U1')).toMatchObject({ type: 'link', txId: 'O1', exact: true });
  });
  it('exact order_ref with a different merchant still needs the merchant to match', () => {
    const a = tx({ id: 'A', date: '2026-10-14', amountPaise: 48600, merchant: 'Swiggy', orderRef: 'ORD-1' });
    const r = plan({ merchant: 'Myntra', order_ref: 'ORD-1' }, [a]);
    expect(r.type).toBe('insert');
  });
  it('exact order_ref with a blank merchant links', () => {
    const a = tx({ id: 'A', date: '2026-10-14', amountPaise: 48600, merchant: 'Swiggy', orderRef: 'ORD-1' });
    expect(plan({ merchant: null, order_ref: 'ORD-1' }, [a])).toMatchObject({ type: 'link', txId: 'A', exact: true });
  });
});

describe("M6: the refund row's order_ref names its original", () => {
  it('a late receipt with the order ref only the refund carries -> links O1, not O2', () => {
    expect(plan({ kind: 'receipt', order_ref: 'SW-9' }, [o1, refund, o2])).toMatchObject({ type: 'link', txId: 'O1', orderRef: 'SW-9', exact: true });
  });
});
