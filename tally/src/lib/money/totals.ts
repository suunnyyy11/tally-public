import type { Month, Tx } from './types';
import { daysInMonth, monthKey } from './dates';

export function countsAsSpending(tx: Tx): boolean {
  return tx.kind === 'spend' && tx.status === 'active';
}

function counted(txs: Tx[], m: Month): Tx[] {
  const key = monthKey(m);
  return txs.filter((t) => countsAsSpending(t) && t.date.startsWith(key));
}

/** Active untied-cashback rows in the month; tied cashback already reduced its purchase (counted 0). */
function cashback(txs: Tx[], m: Month): Tx[] {
  const key = monthKey(m);
  return txs.filter((t) => t.kind === 'cashback' && t.status === 'active' && t.date.startsWith(key));
}

/** Month total: counted spend minus untied cashback, floored at 0. */
export function spentInMonth(txs: Tx[], m: Month): number {
  const spent = counted(txs, m).reduce((s, t) => s + t.countedPaise, 0);
  const back = cashback(txs, m).reduce((s, t) => s + t.countedPaise, 0);
  return Math.max(0, spent - back);
}

export function spentByCategory(txs: Tx[], m: Month): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of counted(txs, m)) out[t.categoryId] = (out[t.categoryId] ?? 0) + t.countedPaise;
  return out;
}

/** Cumulative spend per day (net of untied cashback; each value floored at 0, so the last equals spentInMonth); index 0 = day 1. Days past the month's end carry its full total. */
export function cumulativeByDay(txs: Tx[], m: Month, uptoDay: number): number[] {
  const perDay = new Array<number>(daysInMonth(m)).fill(0);
  for (const t of counted(txs, m)) perDay[Number(t.date.slice(8, 10)) - 1] += t.countedPaise;
  for (const t of cashback(txs, m)) perDay[Number(t.date.slice(8, 10)) - 1] -= t.countedPaise;
  const out: number[] = [];
  let run = 0;
  for (let d = 0; d < uptoDay; d++) {
    run += perDay[d] ?? 0;
    out.push(Math.max(0, run));
  }
  return out;
}
