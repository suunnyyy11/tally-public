import { MONTHS_LONG, lastCompleteMonths, monthKey, monthOf } from './dates';
import type { Month } from './types';

export type Mood = 'happy' | 'worried' | 'over';

/** Paisa's mood on Home: over budget beats ahead-of-pace, which beats happy. */
export function heroMood(a: { spentPaise: number; budgetPaise: number | null; usualTodayPaise: number | null }): Mood {
  if (a.budgetPaise != null && a.spentPaise > a.budgetPaise) return 'over';
  if (a.usualTodayPaise != null && a.spentPaise > a.usualTodayPaise) return 'worried';
  return 'happy';
}

/** True when Tally has data from the first week of `m`, so its total is a whole month, not a part. */
function trackedFromStart(m: Month, firstDate: string | null): boolean {
  return firstDate != null && firstDate <= `${monthKey(m)}-07`;
}

/**
 * Amount a finished month came in under budget, or null when it wasn't under budget, has no budget,
 * isn't finished, or wasn't tracked from its start. Budgets have no history, so today's budget stands in.
 */
export function pastMonthWin(a: {
  month: Month;
  today: string;
  budgetPaise: number | null;
  spentPaise: number;
  firstDate: string | null;
}): number | null {
  const now = monthOf(a.today);
  if (a.month.year * 12 + a.month.month >= now.year * 12 + now.month) return null;
  if (a.budgetPaise == null || a.budgetPaise <= 0) return null;
  if (!trackedFromStart(a.month, a.firstDate)) return null;
  if (a.spentPaise <= 0 || a.spentPaise >= a.budgetPaise) return null;
  return a.budgetPaise - a.spentPaise;
}

/** The Home celebration: shown on days 1-3 of a month when last month finished under budget. */
export function lastMonthWin(a: {
  today: string;
  budgetPaise: number | null;
  lastMonthSpentPaise: number;
  firstDate: string | null;
}): { label: string; underPaise: number; key: string } | null {
  if (Number(a.today.slice(8, 10)) > 3) return null;
  const last = lastCompleteMonths(a.today, 1)[0];
  const under = pastMonthWin({ month: last, today: a.today, budgetPaise: a.budgetPaise, spentPaise: a.lastMonthSpentPaise, firstDate: a.firstDate });
  return under == null ? null : { label: MONTHS_LONG[last.month - 1], underPaise: under, key: monthKey(last) };
}

/** Value shown at progress t (0..1) of a count-up: eases out, whole rupees on the way, exact at the end. */
export function countUpValue(targetPaise: number, t: number): number {
  if (t >= 1 || targetPaise <= 0) return targetPaise;
  if (t <= 0) return 0;
  const eased = 1 - (1 - t) ** 3;
  return Math.min(targetPaise, Math.floor((targetPaise * eased) / 100) * 100);
}
