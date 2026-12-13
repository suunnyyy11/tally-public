import type { Category, Month, Tx } from './types';
import { addDays, monthKey } from './dates';
import { merchantKey } from '../merchant';
import { countsAsSpending, spentInMonth } from './totals';

const MIN_USUAL_PAISE = 30000; // categories with a usual under ₹300 are too noisy to call out

export function headlineFinding(
  spentByCat: Record<string, number>,
  usualByCatToday: Record<string, number> | null,
  categories: Category[],
): { text: string; alert: boolean } {
  if (usualByCatToday === null) {
    return { text: 'Your first month with Tally', alert: false };
  }
  let best: { name: string; ratio: number } | null = null;
  for (const c of categories) {
    const usual = usualByCatToday[c.id] ?? 0;
    if (usual < MIN_USUAL_PAISE) continue;
    const ratio = (spentByCat[c.id] ?? 0) / usual;
    if (!best || ratio > best.ratio) best = { name: c.name, ratio };
  }
  if (best && best.ratio > 1.1) {
    return { text: `Spending on ${best.name} is running ${Math.round((best.ratio - 1) * 100)}% above your usual pace`, alert: true };
  }
  return { text: 'Every category is close to your usual pace', alert: false };
}

/** Spending per day for the `days` days ending at `endDate` (inclusive), oldest first. */
export function dailyTotals(txs: Tx[], endDate: string, days: number): { date: string; paise: number }[] {
  const start = addDays(endDate, -(days - 1));
  const out = Array.from({ length: days }, (_, i) => ({ date: addDays(start, i), paise: 0 }));
  const index = new Map(out.map((d, i) => [d.date, i]));
  for (const t of txs) {
    const i = index.get(t.date);
    if (i != null && countsAsSpending(t)) out[i].paise += t.countedPaise;
  }
  return out;
}

export function monthlyInOut(txs: Tx[], months: Month[]): { month: Month; inPaise: number; outPaise: number }[] {
  return months.map((month) => {
    const key = monthKey(month);
    const inPaise = txs
      .filter((t) => t.kind === 'income' && t.status === 'active' && t.date.startsWith(key))
      .reduce((s, t) => s + t.amountPaise, 0);
    return { month, inPaise, outPaise: spentInMonth(txs, month) };
  });
}

function spendRows(txs: Tx[], m: Month): Tx[] {
  const key = monthKey(m);
  return txs.filter((t) => countsAsSpending(t) && t.date.startsWith(key));
}

/** Groups by merchant key, so "Swiggy" and "SWIGGY*BLR" are one. Shown under the first name seen. */
export function topMerchants(txs: Tx[], m: Month, n: number): { merchant: string; paise: number }[] {
  const groups = new Map<string, { merchant: string; paise: number }>();
  for (const t of spendRows(txs, m)) {
    const name = t.merchant.trim() || 'Unknown';
    const key = merchantKey(name) || name.toLowerCase();
    const g = groups.get(key) ?? { merchant: name, paise: 0 };
    g.paise += t.countedPaise;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.paise - a.paise).slice(0, n);
}

/** Heat level per day: 0 for no spend, 1-3 by quantile rank among the non-zero days. */
export function heatLevels(values: number[]): number[] {
  const nz = values.filter((v) => v > 0);
  return values.map((v) => {
    if (v <= 0) return 0;
    const rank = nz.filter((x) => x <= v).length;
    return Math.min(3, Math.max(1, Math.ceil((3 * rank) / nz.length)));
  });
}

export type MonthSummary = {
  spentPaise: number;
  biggestDay: { date: string; paise: number };
  mostVisited: { merchant: string; count: number };
  autoPct: number;
};

/** null when the month has no spending. */
export function lastMonthSummary(txs: Tx[], m: Month): MonthSummary | null {
  const rows = spendRows(txs, m);
  if (rows.length === 0) return null;
  const byDay = new Map<string, number>();
  const byMerchant = new Map<string, { merchant: string; count: number }>();
  for (const t of rows) {
    byDay.set(t.date, (byDay.get(t.date) ?? 0) + t.countedPaise);
    const name = t.merchant.trim() || 'Unknown';
    const key = merchantKey(name) || name.toLowerCase();
    const g = byMerchant.get(key) ?? { merchant: name, count: 0 };
    g.count += 1;
    byMerchant.set(key, g);
  }
  const [date, paise] = [...byDay.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  const mostVisited = [...byMerchant.values()].sort((a, b) => b.count - a.count)[0];
  return {
    // Same figure as every other "spent" in the app: untied cashback comes off the month total.
    spentPaise: spentInMonth(txs, m),
    biggestDay: { date, paise },
    mostVisited,
    autoPct: Math.round((rows.filter((t) => t.source === 'email').length / rows.length) * 100),
  };
}
