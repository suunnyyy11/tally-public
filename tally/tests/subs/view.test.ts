import { describe, expect, it } from 'vitest';
import { isPriceRise, type SubRow } from '../../src/lib/suggest/rules';
import { lastChargeTxId, sameAmount, subFlags, subsSummary, upcomingRenewals } from '../../src/lib/subs/view';
import { cleanLabel } from '../../src/lib/text';
import { cleanLabel as reExported } from '../../src/lib/recap/build';
import type { Tx } from '../../src/lib/money/types';

const TODAY = '2026-12-10';
function sub(over: Partial<SubRow> = {}): SubRow {
  return {
    id: 's1', merchantKey: 'netflix', name: 'Netflix', amountPaise: 64900, cycle: 'monthly',
    nextRenewal: '2026-12-12', lastChargedOn: '2026-11-12', previousAmountPaise: null,
    trialEndsOn: null, status: 'confirmed', ...over,
  };
}

describe('isPriceRise', () => {
  it('needs a previous amount, >= 5% and >= Rs 10', () => {
    expect(isPriceRise(79900, null)).toBe(false);
    expect(isPriceRise(79900, 0)).toBe(false);
    expect(isPriceRise(79900, 64900)).toBe(true);
    expect(isPriceRise(20900, 19900)).toBe(true); // exactly 5.02% and Rs 10
    expect(isPriceRise(20800, 19900)).toBe(false); // under Rs 10
    expect(isPriceRise(100500, 100000)).toBe(false); // 0.5%
    expect(isPriceRise(64900, 64900)).toBe(false);
    expect(isPriceRise(50000, 64900)).toBe(false); // a drop
  });
});

describe('cleanLabel', () => {
  it('lives in lib/text and is re-exported from recap/build', () => {
    expect(reExported).toBe(cleanLabel);
    expect(cleanLabel('  a\u0000b\n c  ')).toBe('a b c');
    expect(cleanLabel('x'.repeat(60))).toHaveLength(40);
  });
});

describe('subsSummary', () => {
  it('yearly total, monthly share and count of active subs', () => {
    const subs = [sub({ amountPaise: 64900 }), sub({ id: 's2', merchantKey: 'gym', amountPaise: 1000000, cycle: 'yearly' }), sub({ id: 's3', merchantKey: 'x', status: 'dismissed' })];
    expect(subsSummary(subs)).toEqual({ yearlyPaise: 64900 * 12 + 1000000, monthlyPaise: Math.round((64900 * 12 + 1000000) / 12), count: 2 });
  });
  it('counts a zero-amount trial sub without breaking the totals', () => {
    const subs = [sub({ amountPaise: 64900 }), sub({ id: 't', merchantKey: 'notion', amountPaise: 0, trialEndsOn: '2026-12-20' })];
    expect(subsSummary(subs)).toEqual({ yearlyPaise: 64900 * 12, monthlyPaise: 64900, count: 2 });
  });
  it('is all zero for no subscriptions', () => {
    expect(subsSummary([])).toEqual({ yearlyPaise: 0, monthlyPaise: 0, count: 0 });
  });
});

describe('upcomingRenewals', () => {
  it('lists renewals in the next 30 days, nearest first, skipping dismissed and out of range', () => {
    const subs = [
      sub({ id: 'a', name: 'B', nextRenewal: '2026-12-20' }),
      sub({ id: 'b', name: 'A', nextRenewal: '2026-12-11' }),
      sub({ id: 'c', nextRenewal: '2027-01-09' }), // day 30: in
      sub({ id: 'd', nextRenewal: '2027-01-10' }), // day 31: out
      sub({ id: 'e', nextRenewal: '2026-12-09' }), // past: out
      sub({ id: 'f', nextRenewal: null }),
      sub({ id: 'g', nextRenewal: '2026-12-12', status: 'dismissed' }),
      sub({ id: 'h', nextRenewal: '2026-12-10' }), // today: in
    ];
    expect(upcomingRenewals(subs, TODAY).map((u) => u.sub.id)).toEqual(['h', 'b', 'a', 'c']);
  });
});

describe('subFlags', () => {
  it('has no flags for a plain sub', () => {
    expect(subFlags(sub(), [sub()], TODAY)).toEqual([]);
  });
  it('price up from the previous amount, not an alert', () => {
    const s = sub({ amountPaise: 79900, previousAmountPaise: 19900 });
    expect(subFlags(s, [s], TODAY)).toEqual([{ kind: 'price', text: 'Price up from ₹199', alert: false }]);
  });
  it('trial end is an alert; an ended trial shows nothing', () => {
    const s = sub({ trialEndsOn: '2026-12-12' });
    expect(subFlags(s, [s], TODAY)).toEqual([{ kind: 'trial', text: 'Trial ends 12 Dec', alert: true }]);
    const past = sub({ trialEndsOn: '2026-12-01' });
    expect(subFlags(past, [past], TODAY)).toEqual([]);
  });
  it('names the overlapping services, excluding itself and dismissed ones', () => {
    const n = sub({ id: 'n', merchantKey: 'netflix', name: 'Netflix' });
    const h = sub({ id: 'h', merchantKey: 'hotstar', name: 'Hotstar' });
    const z = sub({ id: 'z', merchantKey: 'zee5', name: 'ZEE5', status: 'dismissed' });
    expect(subFlags(n, [n, h, z], TODAY)).toEqual([{ kind: 'overlap', text: 'Overlaps with Hotstar', alert: false }]);
    const p = sub({ id: 'p', merchantKey: 'sonyliv', name: 'SonyLIV' });
    expect(subFlags(n, [n, h, p], TODAY)[0].text).toBe('Overlaps with Hotstar and SonyLIV');
  });
  it('cleans names shown in labels', () => {
    const n = sub({ id: 'n' });
    const h = sub({ id: 'h', merchantKey: 'hotstar', name: 'Hot\nstar' });
    expect(subFlags(n, [n, h], TODAY)[0].text).toBe('Overlaps with Hot star');
  });
});

describe('lastChargeTxId', () => {
  const t = (id: string, date: string, merchant: string): Tx => ({
    id, date, amountPaise: 64900, countedPaise: 64900, kind: 'spend', status: 'active', merchant,
    categoryId: 'c', source: 'email', needsCheck: false, note: null,
  });
  it('finds the charge on the last charged date for that merchant', () => {
    const txs = [t('1', '2026-11-12', 'Swiggy'), t('2', '2026-11-12', 'NETFLIX.COM'), t('3', '2026-10-12', 'Netflix')];
    expect(lastChargeTxId(sub(), txs)).toBe('2');
  });
  it('is null with no last charge or no match', () => {
    expect(lastChargeTxId(sub({ lastChargedOn: null }), [t('1', '2026-11-12', 'Netflix')])).toBeNull();
    expect(lastChargeTxId(sub(), [t('1', '2026-11-13', 'Netflix')])).toBeNull();
  });
});

describe('sameAmount', () => {
  it('compares parsed paise, not text', () => {
    expect(sameAmount('649', 64900)).toBe(true);
    expect(sameAmount('649.00', 64900)).toBe(true);
    expect(sameAmount(' ₹649.0 ', 64900)).toBe(true);
    expect(sameAmount('1,299', 129900)).toBe(true);
    expect(sameAmount('649.5', 64900)).toBe(false);
    expect(sameAmount('abc', 64900)).toBe(false);
  });
  it('treats 0 as unchanged for a zero-amount trial', () => {
    expect(sameAmount('0', 0)).toBe(true);
    expect(sameAmount('0.00', 0)).toBe(true);
    expect(sameAmount('5', 0)).toBe(false);
  });
});
