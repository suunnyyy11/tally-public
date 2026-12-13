import { daysLeftInclusive } from './dates';

export function safeToSpend(a: { budgetTotalPaise: number; spentPaise: number; today: string }): number | null {
  if (a.budgetTotalPaise <= 0) return null;
  const left = a.budgetTotalPaise - a.spentPaise;
  if (left <= 0) return 0;
  return Math.floor(left / daysLeftInclusive(a.today) / 100) * 100;
}

export function budgetStatus(spentPaise: number, budgetPaise: number): { pct: number; over: boolean; leftPaise: number } {
  const pct = budgetPaise > 0 ? Math.round((spentPaise / budgetPaise) * 100) : 0;
  return { pct, over: spentPaise > budgetPaise, leftPaise: budgetPaise - spentPaise };
}
