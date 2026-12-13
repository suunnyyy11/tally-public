import { describe, it, expect } from 'vitest';
import { countUpValue, heroMood, lastMonthWin, pastMonthWin } from '@/lib/money/mascot';

describe('heroMood', () => {
  it('is over-budget once spending passes the budget', () => {
    expect(heroMood({ spentPaise: 50_001, budgetPaise: 50_000, usualTodayPaise: 60_000 })).toBe('over');
  });
  it('is worried when ahead of the usual pace but under budget', () => {
    expect(heroMood({ spentPaise: 30_000, budgetPaise: 50_000, usualTodayPaise: 20_000 })).toBe('worried');
  });
  it('is happy when on pace and under budget', () => {
    expect(heroMood({ spentPaise: 10_000, budgetPaise: 50_000, usualTodayPaise: 20_000 })).toBe('happy');
  });
  it('is happy at exactly the budget', () => {
    expect(heroMood({ spentPaise: 50_000, budgetPaise: 50_000, usualTodayPaise: null })).toBe('happy');
  });
  it('is happy with no budget and no usual pace yet', () => {
    expect(heroMood({ spentPaise: 99_000, budgetPaise: null, usualTodayPaise: null })).toBe('happy');
  });
  it('is worried with no budget but ahead of the usual pace', () => {
    expect(heroMood({ spentPaise: 99_000, budgetPaise: null, usualTodayPaise: 1_000 })).toBe('worried');
  });
});

describe('lastMonthWin', () => {
  const base = { budgetPaise: 4_000_000, lastMonthSpentPaise: 3_000_000, firstDate: '2026-11-01' };
  it('shows in the first 3 days of a month after an under-budget month', () => {
    expect(lastMonthWin({ ...base, today: '2026-12-03' })).toEqual({ label: 'November', underPaise: 1_000_000, key: '2026-11' });
  });
  it('is gone from the 4th', () => {
    expect(lastMonthWin({ ...base, today: '2026-12-04' })).toBeNull();
  });
  it('needs a budget', () => {
    expect(lastMonthWin({ ...base, budgetPaise: null, today: '2026-12-01' })).toBeNull();
  });
  it('needs last month to be under budget', () => {
    expect(lastMonthWin({ ...base, lastMonthSpentPaise: 4_000_000, today: '2026-12-01' })).toBeNull();
  });
  it('needs last month to be tracked from its first week', () => {
    expect(lastMonthWin({ ...base, firstDate: '2026-11-20', today: '2026-12-01' })).toBeNull();
    expect(lastMonthWin({ ...base, firstDate: null, today: '2026-12-01' })).toBeNull();
    expect(lastMonthWin({ ...base, firstDate: '2026-11-05', today: '2026-12-01' })).not.toBeNull();
  });
  it('needs some spending last month', () => {
    expect(lastMonthWin({ ...base, lastMonthSpentPaise: 0, today: '2026-12-01' })).toBeNull();
  });
  it('crosses the year: January celebrates December', () => {
    expect(lastMonthWin({ ...base, firstDate: '2026-11-01', today: '2027-01-02' })?.label).toBe('December');
  });
});

describe('pastMonthWin', () => {
  const m = { year: 2026, month: 11 };
  it('is the amount under budget for a finished, fully tracked month', () => {
    expect(pastMonthWin({ month: m, today: '2026-12-13', budgetPaise: 100_000, spentPaise: 60_000, firstDate: '2026-11-01' })).toBe(40_000);
  });
  it('is null for the current month', () => {
    expect(pastMonthWin({ month: { year: 2026, month: 12 }, today: '2026-12-13', budgetPaise: 100_000, spentPaise: 1, firstDate: '2026-11-01' })).toBeNull();
  });
  it('is null when over, without a budget, or not tracked from the start', () => {
    expect(pastMonthWin({ month: m, today: '2026-12-13', budgetPaise: 100_000, spentPaise: 100_001, firstDate: '2026-11-01' })).toBeNull();
    expect(pastMonthWin({ month: m, today: '2026-12-13', budgetPaise: null, spentPaise: 1, firstDate: '2026-11-01' })).toBeNull();
    expect(pastMonthWin({ month: m, today: '2026-12-13', budgetPaise: 100_000, spentPaise: 1, firstDate: '2026-11-15' })).toBeNull();
  });
});

describe('countUpValue', () => {
  it('starts at zero and ends on the exact amount, paise included', () => {
    expect(countUpValue(123_456, 0)).toBe(0);
    expect(countUpValue(123_456, 1)).toBe(123_456);
    expect(countUpValue(123_456, 1.7)).toBe(123_456);
  });
  it('shows whole rupees on the way and never passes the target', () => {
    for (const t of [0.1, 0.3, 0.5, 0.8, 0.99]) {
      const v = countUpValue(123_456, t);
      expect(v % 100).toBe(0);
      expect(v).toBeLessThanOrEqual(123_456);
    }
  });
  it('only goes up', () => {
    let prev = -1;
    for (let t = 0; t <= 1; t += 0.05) {
      const v = countUpValue(98_765, t);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
  it('handles zero and negative targets', () => {
    expect(countUpValue(0, 0.5)).toBe(0);
    expect(countUpValue(-5_000, 0.5)).toBe(-5_000);
  });
});
