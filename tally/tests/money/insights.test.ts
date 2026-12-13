import { describe, it, expect } from 'vitest';
import { tx } from './fixtures';
import {
  headlineFinding,
  dailyTotals,
  monthlyInOut,
  topMerchants,
  heatLevels,
  lastMonthSummary,
} from '@/lib/money/insights';
import type { Category } from '@/lib/money/types';

const cats: Category[] = [
  { id: 'food', name: 'Food delivery', kind: 'spend', sort: 1, isSystem: false },
  { id: 'groc', name: 'Groceries', kind: 'spend', sort: 2, isSystem: false },
  { id: 'tiny', name: 'Tiny', kind: 'spend', sort: 3, isSystem: false },
];

describe('headlineFinding', () => {
  it('names the category furthest above its usual pace, as an alert', () => {
    expect(headlineFinding({ food: 354300, groc: 100000 }, { food: 137200, groc: 100000 }, cats)).toEqual({
      text: 'Spending on Food delivery is running 158% above your usual pace',
      alert: true,
    });
  });
  it('says everything is close when no ratio passes 1.1, not an alert', () => {
    expect(headlineFinding({ food: 100000, groc: 105000 }, { food: 100000, groc: 100000 }, cats)).toEqual({
      text: 'Every category is close to your usual pace',
      alert: false,
    });
  });
  it('ignores categories whose usual is under 300 rupees', () => {
    expect(headlineFinding({ tiny: 90000, groc: 100000 }, { tiny: 20000, groc: 100000 }, cats)).toEqual({
      text: 'Every category is close to your usual pace',
      alert: false,
    });
  });
  it('has history on day 1 even when no category clears 300 rupees', () => {
    expect(headlineFinding({ food: 5000 }, { food: 10000 }, cats)).toEqual({
      text: 'Every category is close to your usual pace',
      alert: false,
    });
  });
  it('is the first-month line only with no history', () => {
    const first = { text: 'Your first month with Tally', alert: false };
    expect(headlineFinding({ food: 5000 }, null, cats)).toEqual(first);
  });
});

describe('headlineFinding with history but nothing spent by this day', () => {
  it('treats {} as close to usual, not first month', () => {
    expect(headlineFinding({ food: 5000 }, {}, cats)).toEqual({
      text: 'Every category is close to your usual pace',
      alert: false,
    });
  });
});

describe('dailyTotals', () => {
  it('returns exactly `days` entries ending at endDate, gaps filled with 0', () => {
    const out = dailyTotals(
      [
        tx({ date: '2026-12-09', amountPaise: 12400 }),
        tx({ date: '2026-12-09', amountPaise: 600 }),
        tx({ date: '2026-12-07', amountPaise: 5000 }),
      ],
      '2026-12-09',
      5,
    );
    expect(out).toEqual([
      { date: '2026-12-05', paise: 0 },
      { date: '2026-12-06', paise: 0 },
      { date: '2026-12-07', paise: 5000 },
      { date: '2026-12-08', paise: 0 },
      { date: '2026-12-09', paise: 13000 },
    ]);
  });
  it('skips income, transfers, refunded rows and days outside the window', () => {
    const out = dailyTotals(
      [
        tx({ date: '2026-12-09', amountPaise: 100, kind: 'income' }),
        tx({ date: '2026-12-09', amountPaise: 100, kind: 'transfer' }),
        tx({ date: '2026-12-09', amountPaise: 100, status: 'refunded' }),
        tx({ date: '2026-12-01', amountPaise: 100 }),
      ],
      '2026-12-09',
      3,
    );
    expect(out.map((d) => d.paise)).toEqual([0, 0, 0]);
  });
  it('is 91 entries for the heatmap', () => {
    expect(dailyTotals([], '2026-12-09', 91)).toHaveLength(91);
    expect(dailyTotals([], '2026-12-09', 91)[0].date).toBe('2026-09-10');
  });
});

describe('monthlyInOut', () => {
  it('sums active income as in and spending as out per month, in the given order', () => {
    const out = monthlyInOut(
      [
        tx({ date: '2026-11-02', amountPaise: 5000000, kind: 'income' }),
        tx({ date: '2026-11-03', amountPaise: 200000 }),
        tx({ date: '2026-11-04', amountPaise: 300000, kind: 'transfer' }),
        tx({ date: '2026-12-01', amountPaise: 100000 }),
        tx({ date: '2026-12-02', amountPaise: 700000, kind: 'income', status: 'refunded' }),
      ],
      [{ year: 2026, month: 11 }, { year: 2026, month: 12 }],
    );
    expect(out).toEqual([
      { month: { year: 2026, month: 11 }, inPaise: 5000000, outPaise: 200000 },
      { month: { year: 2026, month: 12 }, inPaise: 0, outPaise: 100000 },
    ]);
  });
});

describe('topMerchants', () => {
  it('groups by merchant key, counts only spending in the month, sorts by paise', () => {
    const m = { year: 2026, month: 12 };
    const out = topMerchants(
      [
        tx({ date: '2026-12-01', amountPaise: 10000, merchant: 'Swiggy' }),
        tx({ date: '2026-12-02', amountPaise: 15000, merchant: 'SWIGGY*BLR' }),
        tx({ date: '2026-12-03', amountPaise: 30000, merchant: 'Zomato' }),
        tx({ date: '2026-12-03', amountPaise: 99999, merchant: 'Salary', kind: 'income' }),
        tx({ date: '2026-11-03', amountPaise: 99999, merchant: 'Old' }),
      ],
      m,
      5,
    );
    expect(out).toEqual([
      { merchant: 'Zomato', paise: 30000 },
      { merchant: 'Swiggy', paise: 25000 },
    ]);
  });
  it('limits to n and labels blank merchants', () => {
    const m = { year: 2026, month: 12 };
    const rows = [
      tx({ date: '2026-12-01', amountPaise: 300, merchant: 'A' }),
      tx({ date: '2026-12-01', amountPaise: 200, merchant: 'B' }),
      tx({ date: '2026-12-01', amountPaise: 100, merchant: '' }),
    ];
    expect(topMerchants(rows, m, 2).map((r) => r.merchant)).toEqual(['A', 'B']);
    expect(topMerchants(rows, m, 3)[2].merchant).toBe('Unknown');
  });
});

describe('heatLevels', () => {
  it('is 0 for zero days and 1-3 by quantile of non-zero days', () => {
    expect(heatLevels([0, 100, 200, 300, 400, 500, 600])).toEqual([0, 1, 1, 2, 2, 3, 3]);
  });
  it('handles all zero, one value and ties', () => {
    expect(heatLevels([0, 0])).toEqual([0, 0]);
    expect(heatLevels([5])).toEqual([3]);
    expect(heatLevels([7, 7, 7])).toEqual([3, 3, 3]);
  });
});

describe('lastMonthSummary', () => {
  const m = { year: 2026, month: 11 };
  it('is null when nothing was spent that month', () => {
    expect(lastMonthSummary([tx({ date: '2026-10-01', amountPaise: 100 })], m)).toBeNull();
  });
  it('gives spent, biggest day, most visited merchant and auto-logged share', () => {
    const s = lastMonthSummary(
      [
        tx({ date: '2026-11-02', amountPaise: 10000, merchant: 'Swiggy', source: 'email' }),
        tx({ date: '2026-11-02', amountPaise: 20000, merchant: 'Swiggy', source: 'email' }),
        tx({ date: '2026-11-09', amountPaise: 25000, merchant: 'Zomato', source: 'quick' }),
        tx({ date: '2026-11-10', amountPaise: 5000, merchant: 'Swiggy', source: 'quick' }),
        tx({ date: '2026-11-10', amountPaise: 99999, kind: 'income', source: 'email' }),
      ],
      m,
    );
    expect(s).toEqual({
      spentPaise: 60000,
      biggestDay: { date: '2026-11-02', paise: 30000 },
      mostVisited: { merchant: 'Swiggy', count: 3 },
      autoPct: 50,
    });
  });
});
