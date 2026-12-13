import type { Month, Tx } from './types';
import { lastCompleteMonths, monthKey } from './dates';
import { countsAsSpending, cumulativeByDay, spentByCategory } from './totals';

/** Usual figures are whole rupees: nobody wants to read "usual by today Rs 3,090.33". */
function wholeRupees(paise: number): number {
  return Math.round(paise / 100) * 100;
}

/**
 * Up to 3 most recent complete months that have any counted spending.
 * When firstDate (the user's first-ever transaction) is given, the month it falls in is skipped
 * as a partial month, unless the user started in the first 3 days of it.
 */
function historyMonths(txs: Tx[], today: string, firstDate?: string | null): Month[] {
  const partialKey = firstDate && Number(firstDate.slice(8, 10)) > 3 ? firstDate.slice(0, 7) : null;
  return lastCompleteMonths(today, 3).filter((m) => {
    const key = monthKey(m);
    if (key === partialKey) return false;
    return txs.some((t) => countsAsSpending(t) && t.date.startsWith(key));
  });
}

export function usualByDay(txs: Tx[], today: string, firstDate?: string | null): number[] | null {
  const months = historyMonths(txs, today, firstDate);
  if (months.length === 0) return null;
  const curves = months.map((m) => cumulativeByDay(txs, m, 31));
  return Array.from({ length: 31 }, (_, i) => wholeRupees(curves.reduce((s, c) => s + c[i], 0) / months.length));
}

function averageByCategory(perMonth: Record<string, number>[]): Record<string, number> {
  const sums: Record<string, number> = {};
  for (const r of perMonth) for (const [k, v] of Object.entries(r)) sums[k] = (sums[k] ?? 0) + v;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(sums)) {
    const avg = wholeRupees(v / perMonth.length);
    if (avg > 0) out[k] = avg;
  }
  return out;
}

export function usualCategoryByDay(
  txs: Tx[],
  today: string,
  day: number,
  firstDate?: string | null,
): Record<string, number> | null {
  const months = historyMonths(txs, today, firstDate);
  if (months.length === 0) return null;
  const upto = months.map((m) => {
    const key = monthKey(m);
    const part = txs.filter((t) => t.date <= `${key}-${String(day).padStart(2, '0')}`);
    return spentByCategory(part, m);
  });
  return averageByCategory(upto);
}

export function usualMonthlyByCategory(
  txs: Tx[],
  today: string,
  firstDate?: string | null,
): Record<string, number> | null {
  const months = historyMonths(txs, today, firstDate);
  if (months.length === 0) return null;
  return averageByCategory(months.map((m) => spentByCategory(txs, m)));
}
