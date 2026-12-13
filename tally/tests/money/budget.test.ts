import { describe, it, expect } from 'vitest';
import { safeToSpend, budgetStatus } from '@/lib/money/budget';

describe('safeToSpend', () => {
  it('floors to whole rupees per remaining day', () => {
    expect(safeToSpend({ budgetTotalPaise: 4000000, spentPaise: 1963600, today: '2026-12-09' })).toBe(88500);
  });
  it('null when no budget', () => {
    expect(safeToSpend({ budgetTotalPaise: 0, spentPaise: 0, today: '2026-12-09' })).toBeNull();
  });
  it('floors at zero when over budget', () => {
    expect(safeToSpend({ budgetTotalPaise: 100000, spentPaise: 500000, today: '2026-12-09' })).toBe(0);
  });
});

describe('budgetStatus', () => {
  it('under budget', () => {
    expect(budgetStatus(354300, 400000)).toEqual({ pct: 89, over: false, leftPaise: 45700 });
  });
  it('over budget', () => {
    expect(budgetStatus(500000, 400000)).toEqual({ pct: 125, over: true, leftPaise: -100000 });
  });
  it('zero budget', () => {
    expect(budgetStatus(0, 0)).toEqual({ pct: 0, over: false, leftPaise: 0 });
    expect(budgetStatus(5000, 0)).toEqual({ pct: 0, over: true, leftPaise: -5000 });
  });
});
