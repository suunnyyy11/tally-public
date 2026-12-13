import { describe, expect, it } from 'vitest';
import { monthlyRecap, weeklyRecap } from '../../src/lib/recap/build';
import type { SubRow } from '../../src/lib/suggest/rules';
import type { Category, Tx } from '../../src/lib/money/types';

let n = 0;
function tx(date: string, merchant: string, rupees: number, over: Partial<Tx> = {}): Tx {
  const paise = Math.round(rupees * 100);
  return {
    id: `t${n++}`, date, amountPaise: paise, countedPaise: paise, kind: 'spend', status: 'active',
    merchant, categoryId: 'food', source: 'email', needsCheck: false, note: null, ...over,
  };
}
const CATS: Category[] = [
  { id: 'food', name: 'Food delivery', kind: 'spend', sort: 1, isSystem: false },
  { id: 'shop', name: 'Shopping', kind: 'spend', sort: 2, isSystem: false },
  { id: 'fun', name: 'Fun', kind: 'spend', sort: 3, isSystem: false },
  { id: 'bills', name: 'Bills', kind: 'spend', sort: 4, isSystem: false },
];
const sub = (over: Partial<SubRow> = {}): SubRow => ({
  id: 's1', merchantKey: 'netflix', name: 'Netflix', amountPaise: 64900, cycle: 'monthly', nextRenewal: '2026-12-12',
  lastChargedOn: '2026-11-12', previousAmountPaise: null, trialEndsOn: null, status: 'confirmed', ...over,
});

// Mon 30 Nov 2026 .. Sun 6 Dec 2026
const WEEK = '2026-11-30';

describe('weeklyRecap', () => {
  it('empty week: zeros, no NaN anywhere, quiet standout', () => {
    const r = weeklyRecap([], CATS, [], WEEK, null);
    expect(r).toMatchObject({ period: 'week', start: '2026-11-30', end: '2026-12-06', totalPaise: 0, usualPaise: null, top: [], renewed: [], txCount: 0 });
    expect(r.standout.kind).toBe('quiet');
    expect(JSON.stringify(r)).not.toMatch(/NaN|undefined|null,"text"/);
    expect(r.standout.text).not.toMatch(/NaN|undefined/);
  });
  it('covers Monday to Sunday in IST dates only', () => {
    const r = weeklyRecap(
      [tx('2026-11-29', 'Before', 999), tx('2026-11-30', 'Mon', 100), tx('2026-12-06', 'Sun', 200), tx('2026-12-07', 'After', 999)],
      CATS, [], WEEK, 50000,
    );
    expect(r.totalPaise).toBe(30000);
    expect(r.txCount).toBe(2);
    expect(r.usualPaise).toBe(50000);
  });
  it('top 3 categories by spend, ties by name; only counted spend', () => {
    const r = weeklyRecap(
      [
        tx('2026-12-01', 'A', 500, { categoryId: 'shop' }), tx('2026-12-01', 'B', 900, { categoryId: 'food' }),
        tx('2026-12-02', 'C', 200, { categoryId: 'fun' }), tx('2026-12-02', 'D', 100, { categoryId: 'bills' }),
        tx('2026-12-02', 'E', 9999, { categoryId: 'bills', kind: 'transfer' }),
        tx('2026-12-02', 'F', 9999, { categoryId: 'bills', status: 'refunded', countedPaise: 0 }),
      ],
      CATS, [], WEEK, null,
    );
    expect(r.top.map((t) => t.name)).toEqual(['Food delivery', 'Shopping', 'Fun']);
    expect(r.top[0]).toEqual({ categoryId: 'food', name: 'Food delivery', paise: 90000 });
    expect(r.totalPaise).toBe(170000);
  });
  it('subtracts untied cashback from the total', () => {
    const r = weeklyRecap([tx('2026-12-01', 'A', 1000), tx('2026-12-02', 'Cb', 100, { kind: 'cashback' })], CATS, [], WEEK, null);
    expect(r.totalPaise).toBe(90000);
  });
  it('standout is the biggest single spend', () => {
    const r = weeklyRecap([tx('2026-12-01', 'Swiggy', 300), tx('2026-12-03', 'Croma', 24999, { categoryId: 'shop' })], CATS, [], WEEK, null);
    expect(r.standout).toEqual({ kind: 'biggest', text: 'Biggest spend: Croma · ₹24,999 on 3 Dec' });
  });
  it('standout is category_up when a category ran 25% above its usual', () => {
    // usual: 4 prior weeks of Food at Rs 1000 each; this week Rs 1300 (+30%), Shopping has one big purchase
    const hist = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'].map((d) => tx(d, 'Swiggy', 1000));
    const r = weeklyRecap([...hist, tx('2026-12-01', 'Swiggy', 1300), tx('2026-12-02', 'Croma', 2000, { categoryId: 'shop' })], CATS, [], WEEK, null);
    expect(r.standout.kind).toBe('category_up');
    expect(r.standout.text).toBe('Food delivery ran 30% above usual · ₹1,300 vs ₹1,000');
  });
  it('1.2x usual is not category_up', () => {
    const hist = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'].map((d) => tx(d, 'Swiggy', 1000));
    const r = weeklyRecap([...hist, tx('2026-12-01', 'Swiggy', 1200)], CATS, [], WEEK, null);
    expect(r.standout.kind).toBe('biggest');
  });
  it('category_up needs a rise of at least Rs 300 in a week', () => {
    const hist = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'].map((d) => tx(d, 'Swiggy', 400));
    const r = weeklyRecap([...hist, tx('2026-12-01', 'Swiggy', 600)], CATS, [], WEEK, null); // +50% but Rs 200
    expect(r.standout.kind).toBe('biggest');
  });
  it('cleans merchant labels: control characters stripped, 40 chars max', () => {
    const r = weeklyRecap([tx('2026-12-01', `Evil\n\u0007Shop ${'x'.repeat(80)}`, 500)], CATS, [], WEEK, null);
    expect(r.standout.text).not.toMatch(/[\u0000-\u001f]/);
    expect(r.standout.text.split(' · ')[0].replace('Biggest spend: ', '').length).toBeLessThanOrEqual(40);
  });
  it('lists subscriptions charged in the week, not dismissed ones', () => {
    const r = weeklyRecap([tx('2026-12-01', 'X', 10)], CATS, [
      sub({ lastChargedOn: '2026-12-02' }), sub({ id: 's2', name: 'Gone', lastChargedOn: '2026-12-02', status: 'dismissed' }),
      sub({ id: 's3', name: 'Old', lastChargedOn: '2026-11-12' }),
    ], WEEK, null);
    expect(r.renewed).toEqual([{ name: 'Netflix', paise: 64900 }]);
  });
  it('does not read the clock', () => {
    const a = weeklyRecap([tx('2026-12-01', 'A', 10)], CATS, [], WEEK, null);
    const b = weeklyRecap([tx('2026-12-01', 'A', 10)], CATS, [], WEEK, null);
    expect(a).toEqual(b);
  });
});

describe('monthlyRecap', () => {
  const NOV = { year: 2026, month: 11 };
  it('covers the whole month with highlights', () => {
    const txs = [
      tx('2026-11-14', 'Croma', 3000, { categoryId: 'shop' }), tx('2026-11-14', 'Swiggy', 1210),
      tx('2026-11-03', 'Swiggy', 400), tx('2026-11-05', 'SWIGGY', 400), tx('2026-11-20', 'Swiggy', 100),
      tx('2026-10-31', 'Out', 777), tx('2026-12-01', 'Out', 777),
    ];
    const r = monthlyRecap(txs, CATS, [], NOV, 800000);
    expect(r).toMatchObject({ period: 'month', start: '2026-11-01', end: '2026-11-30', totalPaise: 511000, usualPaise: 800000, txCount: 5 });
    expect(r.highlights).toEqual(['Busiest day: Sat 14 Nov · ₹4,210', 'Top merchant: Swiggy · 4 orders']);
    expect(r.top[0].name).toBe('Shopping');
  });
  it('omits top merchant when nothing repeats; empty month is clean', () => {
    const r = monthlyRecap([tx('2026-11-03', 'A', 10), tx('2026-11-04', 'B', 20)], CATS, [], NOV, null);
    expect(r.highlights).toEqual(['Busiest day: Wed 4 Nov · ₹20']);
    const e = monthlyRecap([], CATS, [], NOV, null);
    expect(e.totalPaise).toBe(0);
    expect(e.highlights).toEqual([]);
    expect(e.standout.kind).toBe('quiet');
    expect(JSON.stringify(e)).not.toMatch(/NaN|undefined/);
  });
  it('category_up against the previous 3 months', () => {
    const hist = ['2026-08-10', '2026-09-10', '2026-10-10'].map((d) => tx(d, 'Swiggy', 4000));
    const r = monthlyRecap([...hist, tx('2026-11-10', 'Swiggy', 5000), tx('2026-11-11', 'Croma', 5200, { categoryId: 'shop' })], CATS, [], NOV, null);
    expect(r.standout).toEqual({ kind: 'category_up', text: 'Food delivery ran 25% above usual · ₹5,000 vs ₹4,000' });
  });
  it('category_up needs a rise of at least Rs 1,000 in a month', () => {
    const hist = ['2026-08-10', '2026-09-10', '2026-10-10'].map((d) => tx(d, 'Swiggy', 2000));
    const r = monthlyRecap([...hist, tx('2026-11-10', 'Swiggy', 2600)], CATS, [], NOV, null); // +30% but Rs 600
    expect(r.standout.kind).toBe('biggest');
  });
  it('subscriptions renewed in the month', () => {
    const r = monthlyRecap([tx('2026-11-03', 'A', 10)], CATS, [sub({ lastChargedOn: '2026-11-12' })], NOV, null);
    expect(r.renewed).toEqual([{ name: 'Netflix', paise: 64900 }]);
  });
});
