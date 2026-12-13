import { describe, it, expect } from 'vitest';
import { countsAsSpending, spentInMonth, spentByCategory, cumulativeByDay } from '@/lib/money/totals';
import { tx } from './fixtures';

const dec = { year: 2026, month: 12 };
const txs = [
  tx({ date: '2026-12-02', amountPaise: 500 * 100, categoryId: 'food' }),
  tx({ date: '2026-12-03', amountPaise: 1000 * 100, status: 'refunded', countedPaise: 0, categoryId: 'food' }),
  tx({ date: '2026-12-04', amountPaise: 20000 * 100, kind: 'transfer', categoryId: 'transfer' }),
  tx({ date: '2026-12-05', amountPaise: 120000 * 100, kind: 'income', categoryId: 'salary' }),
  tx({ date: '2026-12-06', amountPaise: 2000 * 100, countedPaise: 1500 * 100, categoryId: 'shop' }),
  tx({ date: '2026-11-30', amountPaise: 999 * 100, categoryId: 'food' }),
];

describe('totals', () => {
  it('countsAsSpending: only active spend', () => {
    expect(countsAsSpending(txs[0])).toBe(true);
    expect(countsAsSpending(txs[1])).toBe(false);
    expect(countsAsSpending(txs[2])).toBe(false);
    expect(countsAsSpending(txs[3])).toBe(false);
    expect(countsAsSpending(txs[4])).toBe(true);
  });
  it('spentInMonth uses countedPaise and ignores other months', () => {
    expect(spentInMonth(txs, dec)).toBe(500 * 100 + 1500 * 100);
  });
  it('spentByCategory', () => {
    expect(spentByCategory(txs, dec)).toEqual({ food: 50000, shop: 150000 });
  });
  it('cumulativeByDay', () => {
    const c = cumulativeByDay(txs, dec, 9);
    expect(c).toHaveLength(9);
    expect(c[0]).toBe(0);
    expect(c[1]).toBe(50000);
    expect(c[4]).toBe(50000);
    expect(c[5]).toBe(200000);
    expect(c[8]).toBe(200000);
  });
  it('cumulativeByDay beyond month length carries the full total', () => {
    const feb = [tx({ date: '2026-02-10', amountPaise: 100 })];
    const c = cumulativeByDay(feb, { year: 2026, month: 2 }, 31);
    expect(c).toHaveLength(31);
    expect(c[27]).toBe(100);
    expect(c[30]).toBe(100);
  });

  describe('untied cashback', () => {
    const base = [tx({ date: '2026-12-02', amountPaise: 500 * 100, categoryId: 'food' })];
    const cb = (date: string, rupees: number) =>
      tx({ date, kind: 'cashback', amountPaise: rupees * 100, countedPaise: rupees * 100, categoryId: 'other' });
    it('reduces the month total but not categories', () => {
      const all = [...base, cb('2026-12-09', 50)];
      expect(spentInMonth(all, dec)).toBe(450 * 100);
      expect(spentByCategory(all, dec)).toEqual({ food: 50000 });
    });
    it('floors the month at 0 and ignores other months and tied cashback (counted 0)', () => {
      expect(spentInMonth([...base, cb('2026-12-09', 900)], dec)).toBe(0);
      expect(spentInMonth([...base, cb('2026-11-09', 50)], dec)).toBe(500 * 100);
      expect(spentInMonth([...base, tx({ date: '2026-12-09', kind: 'cashback', amountPaise: 5000, countedPaise: 0 })], dec)).toBe(50000);
    });
    it('cumulativeByDay subtracts, floored per day, and ends equal to spentInMonth', () => {
      const all = [...base, cb('2026-12-01', 30), cb('2026-12-09', 50)];
      const c = cumulativeByDay(all, dec, 31);
      expect(c[0]).toBe(0);
      expect(c[1]).toBe(47000);
      expect(c[8]).toBe(42000);
      expect(c[30]).toBe(spentInMonth(all, dec));
      expect(c[30]).toBe(42000);
    });
  });
});
