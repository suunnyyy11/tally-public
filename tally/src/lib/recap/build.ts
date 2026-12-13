import { merchantKey, merchantKeysMatch } from '@/lib/merchant';
import { addDays, daysInMonth, formatDayMon, lastCompleteMonths, monthKey } from '@/lib/money/dates';
import { formatINR } from '@/lib/money/format';
import { countsAsSpending } from '@/lib/money/totals';
import type { Category, Month, Tx } from '@/lib/money/types';
import type { SubRow } from '@/lib/suggest/rules';
import { cleanLabel } from '@/lib/text';

/**
 * Weekly and monthly recaps. Pure: every figure is computed here from the rows given,
 * the clock is never read. The week is Monday to Sunday of IST calendar dates.
 */

export type RecapData = {
  period: 'week' | 'month';
  start: string;
  end: string;
  totalPaise: number;
  usualPaise: number | null;
  top: { categoryId: string; name: string; paise: number }[];
  standout: { kind: 'biggest' | 'category_up' | 'quiet'; text: string };
  renewed: { name: string; paise: number }[];
  txCount: number;
  highlights?: string[];
};

const TOP_N = 3;
const CATEGORY_UP_NUM = 5; // category_up when spent >= usual x 5/4
const CATEGORY_UP_DEN = 4;
const WEEKS_BACK = 4;
const MONTHS_BACK = 3;
const MIN_PRIOR_PERIODS = 2;
const MIN_RISE_PAISE = { week: 300 * 100, month: 1000 * 100 } as const; // category_up needs an absolute rise too
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export { cleanLabel };

type Range = { start: string; end: string };

const inRange = (date: string, r: Range) => date >= r.start && date <= r.end;

function counted(txs: Tx[], r: Range): Tx[] {
  return txs.filter((t) => countsAsSpending(t) && inRange(t.date, r));
}

/** Counted spend minus untied cashback in the range, floored at 0 (same rule as spentInMonth). */
function totalIn(txs: Tx[], r: Range): number {
  const spent = counted(txs, r).reduce((s, t) => s + t.countedPaise, 0);
  const back = txs
    .filter((t) => t.kind === 'cashback' && t.status === 'active' && inRange(t.date, r))
    .reduce((s, t) => s + t.countedPaise, 0);
  return Math.max(0, spent - back);
}

function byCategory(txs: Tx[], r: Range): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of counted(txs, r)) out.set(t.categoryId, (out.get(t.categoryId) ?? 0) + t.countedPaise);
  return out;
}

function monthRange(m: Month): Range {
  const key = monthKey(m);
  return { start: `${key}-01`, end: `${key}-${String(daysInMonth(m)).padStart(2, '0')}` };
}

/** Average spend per category over earlier periods that lie fully inside the user's history; null when fewer than 2 do. */
function usualByCategory(txs: Tx[], prior: Range[]): Map<string, number> | null {
  const spend = txs.filter(countsAsSpending);
  if (spend.length === 0) return null;
  const earliest = spend.reduce((min, t) => (t.date < min ? t.date : min), spend[0].date);
  const usable = prior.filter((r) => r.start >= earliest);
  if (usable.length < MIN_PRIOR_PERIODS) return null;
  const sums = new Map<string, number>();
  for (const r of usable) for (const [c, p] of byCategory(txs, r)) sums.set(c, (sums.get(c) ?? 0) + p);
  const avg = new Map<string, number>();
  for (const [c, p] of sums) avg.set(c, Math.round(p / usable.length));
  return avg;
}

function standoutFor(period: 'week' | 'month', txs: Tx[], r: Range, cats: Map<string, number>, usual: Map<string, number> | null, name: (id: string) => string): RecapData['standout'] {
  const rows = counted(txs, r);
  if (rows.length === 0) return { kind: 'quiet', text: `A quiet ${period}: nothing spent.` };

  if (usual) {
    let best: { id: string; paise: number; usual: number } | null = null;
    for (const [id, paise] of cats) {
      const u = usual.get(id) ?? 0;
      if (!(u > 0) || paise * CATEGORY_UP_DEN < u * CATEGORY_UP_NUM || paise - u < MIN_RISE_PAISE[period]) continue;
      if (!best || paise - u > best.paise - best.usual) best = { id, paise, usual: u };
    }
    if (best) {
      const pct = Math.round((best.paise / best.usual - 1) * 100);
      return { kind: 'category_up', text: `${name(best.id)} ran ${pct}% above usual · ${formatINR(best.paise)} vs ${formatINR(best.usual)}` };
    }
  }

  const biggest = [...rows].sort((a, b) => b.countedPaise - a.countedPaise || a.date.localeCompare(b.date) || a.id.localeCompare(b.id))[0];
  const who = cleanLabel(biggest.merchant ?? '') || 'a purchase';
  return { kind: 'biggest', text: `Biggest spend: ${who} · ${formatINR(biggest.countedPaise)} on ${formatDayMon(biggest.date)}` };
}

/** Within 10% of the sub's current or previous price: a renewal, not some other purchase from the merchant. */
function nearPrice(s: SubRow, paise: number): boolean {
  return [s.amountPaise, s.previousAmountPaise ?? 0].some((p) => p > 0 && Math.abs(paise - p) * 10 <= p);
}

/**
 * What the sub actually cost in the range: the counted amounts of its charges there (spends from a matching
 * merchant on its last-charge day or near its price; refunded ones count 0). Null when nothing is left to show
 * (no charge in the range, or every charge refunded). With no charge rows at all it falls back to the sub's
 * amount when its last charge falls in the range.
 */
function renewedIn(txs: Tx[], s: SubRow, r: Range): number | null {
  const charges = txs.filter(
    (t) =>
      t.kind === 'spend' &&
      inRange(t.date, r) &&
      merchantKeysMatch(merchantKey(t.merchant ?? ''), s.merchantKey) &&
      (t.date === s.lastChargedOn || nearPrice(s, t.amountPaise)),
  );
  if (charges.length === 0) return s.lastChargedOn !== null && inRange(s.lastChargedOn, r) ? s.amountPaise : null;
  const paise = charges.filter((t) => t.status === 'active').reduce((sum, t) => sum + t.countedPaise, 0);
  return paise > 0 ? paise : null;
}

function build(period: 'week' | 'month', txs: Tx[], categories: Category[], subs: SubRow[], r: Range, prior: Range[], usualPaise: number | null): RecapData {
  const name = (id: string) => cleanLabel(categories.find((c) => c.id === id)?.name ?? '') || 'Other';
  const cats = byCategory(txs, r);
  const top = [...cats]
    .filter(([, paise]) => paise > 0)
    .map(([categoryId, paise]) => ({ categoryId, name: name(categoryId), paise }))
    .sort((a, b) => b.paise - a.paise || a.name.localeCompare(b.name))
    .slice(0, TOP_N);
  const renewed = subs
    .filter((s) => s.status !== 'dismissed')
    .flatMap((s) => {
      const paise = renewedIn(txs, s, r);
      return paise === null ? [] : [{ name: cleanLabel(s.name), paise }];
    })
    .sort((a, b) => b.paise - a.paise || a.name.localeCompare(b.name));
  return {
    period,
    start: r.start,
    end: r.end,
    totalPaise: totalIn(txs, r),
    usualPaise,
    top,
    standout: standoutFor(period, txs, r, cats, usualByCategory(txs, prior), name),
    renewed,
    txCount: counted(txs, r).length,
  };
}

/** `weekStart` must be a Monday (YYYY-MM-DD, IST). The week runs Monday to Sunday. */
export function weeklyRecap(txs: Tx[], categories: Category[], subs: SubRow[], weekStart: string, usualWeekPaise: number | null): RecapData {
  const r = { start: weekStart, end: addDays(weekStart, 6) };
  const prior: Range[] = [];
  for (let i = 1; i <= WEEKS_BACK; i++) {
    const start = addDays(weekStart, -7 * i);
    prior.push({ start, end: addDays(start, 6) });
  }
  return build('week', txs, categories, subs, r, prior, usualWeekPaise);
}

function weekday(date: string): string {
  return DOW[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

export function monthlyRecap(txs: Tx[], categories: Category[], subs: SubRow[], month: Month, usualMonthPaise: number | null): RecapData {
  const r = monthRange(month);
  const prior = lastCompleteMonths(r.start, MONTHS_BACK).map(monthRange);
  const data = build('month', txs, categories, subs, r, prior, usualMonthPaise);

  const rows = counted(txs, r);
  const highlights: string[] = [];
  if (rows.length > 0) {
    const perDay = new Map<string, number>();
    for (const t of rows) perDay.set(t.date, (perDay.get(t.date) ?? 0) + t.countedPaise);
    const [day, paise] = [...perDay].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    highlights.push(`Busiest day: ${weekday(day)} ${formatDayMon(day)} · ${formatINR(paise)}`);

    const merchants = new Map<string, { count: number; paise: number; names: Map<string, number> }>();
    for (const t of rows) {
      const key = merchantKey(t.merchant ?? '');
      if (!key) continue;
      const m = merchants.get(key) ?? { count: 0, paise: 0, names: new Map() };
      m.count += 1;
      m.paise += t.countedPaise;
      const label = cleanLabel(t.merchant);
      m.names.set(label, (m.names.get(label) ?? 0) + 1);
      merchants.set(key, m);
    }
    const best = [...merchants.values()].sort((a, b) => b.count - a.count || b.paise - a.paise)[0];
    if (best && best.count >= 2) {
      const label = [...best.names].sort((a, b) => b[1] - a[1])[0][0];
      highlights.push(`Top merchant: ${label} · ${best.count} orders`);
    }
  }
  return { ...data, highlights };
}
