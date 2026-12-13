import { describe, it, expect } from 'vitest';
import { usualByDay, usualCategoryByDay, usualMonthlyByCategory } from '@/lib/money/usual';
import { tx } from './fixtures';

describe('usual', () => {
  it('no history -> null', () => {
    expect(usualByDay([], '2026-12-09')).toBeNull();
    expect(usualCategoryByDay([], '2026-12-09', 5)).toBeNull();
    expect(usualMonthlyByCategory([], '2026-12-09')).toBeNull();
  });
  it('current month alone is not history', () => {
    expect(usualByDay([tx({ date: '2026-12-02', amountPaise: 100 })], '2026-12-09')).toBeNull();
  });
  it('short past month uses its full total for later days', () => {
    // today in March; only Feb (28 days) has data, total Rs 28,000
    const txs = [
      tx({ date: '2026-02-01', amountPaise: 1000 * 100 }),
      tx({ date: '2026-02-14', amountPaise: 12000 * 100 }),
      tx({ date: '2026-02-28', amountPaise: 15000 * 100 }),
    ];
    const u = usualByDay(txs, '2026-03-15')!;
    expect(u).toHaveLength(31);
    expect(u[0]).toBe(100000);
    expect(u[13]).toBe(1300000);
    expect(u[27]).toBe(2800000);
    expect(u[29]).toBe(2800000); // day 30
    expect(u[30]).toBe(2800000); // day 31
  });
  it('averages over months that have data, skipping empty ones', () => {
    // today 2026-12-09: Nov has 30000, Oct empty, Sep 10000
    const txs = [
      tx({ date: '2026-11-30', amountPaise: 30000 * 100 }),
      tx({ date: '2026-09-01', amountPaise: 10000 * 100 }),
    ];
    const u = usualByDay(txs, '2026-12-09')!;
    expect(u[30]).toBe(2000000);
    expect(u[0]).toBe(500000);
    expect(usualMonthlyByCategory(txs, '2026-12-09')).toEqual({ food: 2000000 });
  });
  it('category usual by day and monthly', () => {
    const txs = [
      tx({ date: '2026-11-05', amountPaise: 1000, categoryId: 'food' }),
      tx({ date: '2026-11-20', amountPaise: 3000, categoryId: 'shop' }),
      tx({ date: '2026-10-05', amountPaise: 3000, categoryId: 'food' }),
    ];
    expect(usualCategoryByDay(txs, '2026-12-09', 10)).toEqual({ food: 2000 });
    expect(usualCategoryByDay(txs, '2026-12-09', 31)).toEqual({ food: 2000, shop: 1500 });
    expect(usualMonthlyByCategory(txs, '2026-12-09')).toEqual({ food: 2000, shop: 1500 });
  });
  it('rounds every usual figure to whole rupees', () => {
    // Nov Rs 1,000.50 and Oct Rs 1,001.00 on day 5 -> mean 100075 paise -> 100100
    const txs = [
      tx({ date: '2026-11-05', amountPaise: 100050 }),
      tx({ date: '2026-10-05', amountPaise: 100100 }),
    ];
    const u = usualByDay(txs, '2026-12-09')!;
    expect(u.every((v) => v % 100 === 0)).toBe(true);
    expect(u[4]).toBe(100100);
    expect(usualCategoryByDay(txs, '2026-12-09', 10)).toEqual({ food: 100100 });
    expect(usualMonthlyByCategory(txs, '2026-12-09')).toEqual({ food: 100100 });
  });
  it('ignores transfer, income and refunded rows', () => {
    const txs = [
      tx({ date: '2026-11-05', amountPaise: 500000, kind: 'transfer', countedPaise: 0 }),
      tx({ date: '2026-11-06', amountPaise: 500000, kind: 'income', countedPaise: 0 }),
      tx({ date: '2026-11-07', amountPaise: 500000, status: 'refunded', countedPaise: 0 }),
    ];
    expect(usualByDay(txs, '2026-12-09')).toBeNull();
    expect(usualCategoryByDay(txs, '2026-12-09', 31)).toBeNull();
    expect(usualMonthlyByCategory(txs, '2026-12-09')).toBeNull();
  });
  it('a partial first month (first tx after day 3) is not history', () => {
    const txs = [tx({ date: '2026-11-20', amountPaise: 500000 })];
    expect(usualByDay(txs, '2026-12-09', '2026-11-20')).toBeNull();
    expect(usualCategoryByDay(txs, '2026-12-09', 31, '2026-11-20')).toBeNull();
    expect(usualMonthlyByCategory(txs, '2026-12-09', '2026-11-20')).toBeNull();
    // without firstDate the old behaviour holds
    expect(usualMonthlyByCategory(txs, '2026-12-09')).toEqual({ food: 500000 });
  });
  it('a first month that started on day 3 or earlier is history', () => {
    const txs = [tx({ date: '2026-11-02', amountPaise: 500000 })];
    expect(usualMonthlyByCategory(txs, '2026-12-09', '2026-11-02')).toEqual({ food: 500000 });
    expect(usualByDay(txs, '2026-12-09', '2026-11-02')).not.toBeNull();
  });
  it('only the first month is skipped; later months still count', () => {
    const txs = [
      tx({ date: '2026-10-20', amountPaise: 100000 }),
      tx({ date: '2026-11-10', amountPaise: 300000 }),
    ];
    expect(usualMonthlyByCategory(txs, '2026-12-09', '2026-10-20')).toEqual({ food: 300000 });
  });
});
