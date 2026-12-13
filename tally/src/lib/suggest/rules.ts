import { merchantKey } from '@/lib/merchant';
import { formatINR } from '@/lib/money/format';
import { addDays, monthKey, monthOf } from '@/lib/money/dates';
import { spentByCategory } from '@/lib/money/totals';
import type { Budget, Category, Tx } from '@/lib/money/types';
import { overlapGroups, yearlyTotal, type Cycle, type SubStatus } from '@/lib/subs/detect';
import { cleanLabel } from '@/lib/text';

/** A merchant or subscription name as shown in a notification: control characters stripped, 40 chars max. */
const label = (raw: string | null | undefined, fallback = 'A merchant'): string => cleanLabel(raw ?? '') || fallback;

/**
 * Suggestion rules. Pure and deterministic: "today" is an argument, the clock is never read.
 * All text is templated and every figure comes from code (formatINR), never from a model.
 */

/** Matches notifications.kind (0005_engage.sql, widened with 'ai' in 0007_llm.sql). */
export type NotificationKind =
  | 'renewal' | 'trial' | 'price_rise' | 'overlap' | 'pace' | 'budget80' | 'budget100'
  | 'unusual' | 'double_charge' | 'recap' | 'gmail' | 'ai';

/** A subscriptions row in app shape. */
export type SubRow = {
  id: string;
  merchantKey: string;
  name: string;
  amountPaise: number;
  cycle: Cycle;
  nextRenewal: string | null;
  lastChargedOn: string | null;
  previousAmountPaise: number | null;
  trialEndsOn: string | null;
  status: SubStatus;
};

export type Suggestion = {
  kind: NotificationKind;
  dedupeKey: string;
  title: string;
  body: string;
  href: string | null;
  priority: number;
  exempt: boolean;
};

export type SuggestionInput = {
  today: string;
  txs: Tx[];
  subs: SubRow[];
  budgets: Budget[];
  categories: Category[];
  /** Per category: what the user usually has spent by this day of the month. Null when there is not enough history. */
  usualByCatToday: Record<string, number> | null;
};

const PRIORITY = { renewal: 100, trial: 95, budget100: 90, double_charge: 80, unusual: 70, budget80: 60, pace: 50, price_rise: 40, overlap: 30 } as const;

const SOON_DAYS = 3; // renewals and trials ending
const RECENT_DAYS = 7; // double charges and unusual purchases are only reported while fresh
const DOUBLE_WINDOW_DAYS = 2;
const UNUSUAL_FACTOR = 3;
const UNUSUAL_MIN_HISTORY = 3;
const UNUSUAL_MIN_EXCESS_PAISE = 200 * 100; // and at least Rs 200 over the median
const PACE_FACTOR = 1.25;
const PACE_MIN_OVER_PAISE = 500 * 100; // Rs 500
const PRICE_RISE_PCT = 105; // new amount >= previous x 1.05 ...
const PRICE_RISE_MIN_PAISE = 10 * 100; // ... and the rise is at least Rs 10

/** A real price rise: at least 5% and at least Rs 10 above the previous amount. Shared with the Subscriptions tab. */
export function isPriceRise(amountPaise: number, previousPaise: number | null): boolean {
  if (previousPaise === null || !(previousPaise > 0)) return false;
  return amountPaise * 100 >= previousPaise * PRICE_RISE_PCT && amountPaise - previousPaise >= PRICE_RISE_MIN_PAISE;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

function inDays(n: number): string {
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  return `in ${n} days`;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function sug(kind: NotificationKind, dedupeKey: string, title: string, body: string, href: string | null, exempt = false): Suggestion {
  return { kind, dedupeKey, title, body, href, priority: PRIORITY[kind as keyof typeof PRIORITY] ?? 0, exempt };
}

export function buildSuggestions(input: SuggestionInput): Suggestion[] {
  const { today, txs, budgets, categories, usualByCatToday } = input;
  const subs = input.subs.filter((s) => s.status !== 'dismissed');
  const catName = (id: string) => categories.find((c) => c.id === id)?.name ?? 'A category';
  const out: Suggestion[] = [];

  // Renewals and trials ending, within 3 days.
  for (const s of subs) {
    const amount = s.amountPaise > 0 ? ` · ${formatINR(s.amountPaise)}` : '';
    const trialSoon = s.trialEndsOn !== null && daysBetween(today, s.trialEndsOn) >= 0 && daysBetween(today, s.trialEndsOn) <= SOON_DAYS;
    if (trialSoon && s.trialEndsOn) {
      const d = daysBetween(today, s.trialEndsOn);
      out.push(sug('trial', `trial:${s.id}:${s.trialEndsOn}`,
        `${label(s.name, 'A subscription')} trial ends ${inDays(d)}${s.amountPaise > 0 ? ` · ${formatINR(s.amountPaise)} after` : ''}`,
        `The free trial converts to a paid ${s.cycle} plan on ${s.trialEndsOn}.`, '/subscriptions', true));
    }
    if (s.nextRenewal && !(trialSoon && s.trialEndsOn === s.nextRenewal)) {
      const d = daysBetween(today, s.nextRenewal);
      if (d >= 0 && d <= SOON_DAYS) {
        out.push(sug('renewal', `renewal:${s.id}:${s.nextRenewal}`, `${label(s.name, 'A subscription')} renews ${inDays(d)}${amount}`,
          `Next ${s.cycle} charge on ${s.nextRenewal}.`, '/subscriptions', true));
      }
    }
  }

  // Budgets: one suggestion per category, the highest level reached.
  const month = monthOf(today);
  const spent = spentByCategory(txs, month);
  const budgeted = new Set<string>();
  for (const b of budgets) {
    if (!(b.monthlyPaise > 0)) continue;
    budgeted.add(b.categoryId);
    const used = spent[b.categoryId] ?? 0;
    const name = catName(b.categoryId);
    if (used > b.monthlyPaise) {
      out.push(sug('budget100', `budget100:${b.categoryId}:${monthKey(month)}`, `${name} is over budget`,
        `${formatINR(used)} spent against a budget of ${formatINR(b.monthlyPaise)} this month.`, '/budgets'));
    } else if (used * 100 >= b.monthlyPaise * 80) {
      const pct = Math.floor((used * 100) / b.monthlyPaise);
      out.push(sug('budget80', `budget80:${b.categoryId}:${monthKey(month)}`, `${name} is at ${pct}% of its budget`,
        `${formatINR(used)} of ${formatINR(b.monthlyPaise)} used this month.`, '/budgets'));
    }
  }

  // Pace: ahead of usual, for categories without a budget.
  if (usualByCatToday) {
    for (const [cat, usual] of Object.entries(usualByCatToday)) {
      if (budgeted.has(cat) || !(usual > 0)) continue;
      const used = spent[cat] ?? 0;
      if (used >= usual * PACE_FACTOR && used - usual >= PACE_MIN_OVER_PAISE) {
        out.push(sug('pace', `pace:${cat}:${monthKey(month)}`, `${catName(cat)} is running ahead of usual`,
          `${formatINR(used)} so far this month against ${formatINR(usual)} usual by today.`, '/insights'));
      }
    }
  }

  // Charges: double and unusual, only while recent.
  const recentFrom = addDays(today, -RECENT_DAYS);
  const live = txs.filter((t) => t.kind === 'spend' && t.status === 'active' && t.date <= today);

  const groups = new Map<string, Tx[]>();
  for (const t of live) {
    const key = merchantKey(t.merchant ?? '');
    if (!key || t.source !== 'email') continue;
    const g = `${key}|${t.amountPaise}`;
    groups.set(g, [...(groups.get(g) ?? []), t]);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1];
      const b = list[i];
      if (b.date >= recentFrom && daysBetween(a.date, b.date) <= DOUBLE_WINDOW_DAYS) {
        out.push(sug('double_charge', `double:${a.id}:${b.id}`, `${label(b.merchant)} charged ${formatINR(b.amountPaise)} twice`,
          `Two charges of the same amount from ${label(b.merchant)} on ${a.date} and ${b.date}.`, '/history'));
      }
    }
  }

  for (const t of live) {
    if (t.date < recentFrom) continue;
    const key = merchantKey(t.merchant ?? '');
    if (!key) continue;
    const earlier = live.filter((e) => e.id !== t.id && e.date < t.date && merchantKey(e.merchant ?? '') === key);
    if (earlier.length < UNUSUAL_MIN_HISTORY) continue;
    const usual = median(earlier.map((e) => e.amountPaise));
    if (usual > 0 && t.amountPaise >= UNUSUAL_FACTOR * usual && t.amountPaise - usual >= UNUSUAL_MIN_EXCESS_PAISE) {
      out.push(sug('unusual', `unusual:${t.id}`, `${label(t.merchant)} ${formatINR(t.amountPaise)} is far above usual`,
        `Your usual at ${label(t.merchant)} is about ${formatINR(Math.round(usual))}.`, '/history'));
    }
  }

  // Price rises.
  for (const s of subs) {
    const prev = s.previousAmountPaise;
    if (prev !== null && isPriceRise(s.amountPaise, prev)) {
      out.push(sug('price_rise', `price:${s.id}:${s.amountPaise}`, `${label(s.name, 'A subscription')} is now ${formatINR(s.amountPaise)} · was ${formatINR(prev)}`,
        `The ${s.cycle} price went up by ${formatINR(s.amountPaise - prev)}.`, '/subscriptions'));
    }
  }

  // Overlapping services.
  const subLikes = subs.map((s) => ({ merchantKey: s.merchantKey, amountPaise: s.amountPaise, cycle: s.cycle, status: s.status }));
  for (const keys of overlapGroups(subLikes)) {
    const members = keys.map((k) => subs.find((s) => s.merchantKey === k)).filter((s): s is SubRow => s !== undefined);
    const total = yearlyTotal(subLikes.filter((s) => keys.includes(s.merchantKey)));
    out.push(sug('overlap', `overlap:${[...keys].sort().join(',')}`, `${joinNames(members.map((m) => label(m.name, 'A subscription')))} overlap`,
      `They do the same job and cost ${formatINR(total)} a year together.`, '/subscriptions'));
  }

  return out.sort((a, b) => b.priority - a.priority || a.dedupeKey.localeCompare(b.dedupeKey));
}

/** Drops dedupe keys already sent, then returns every exempt suggestion, plus the highest-priority non-exempt ones while today's single slot is free. */
export function pickNotifications(
  sugs: Suggestion[],
  alreadySentTodayNonExempt: number,
  sentKeys: ReadonlySet<string> = new Set(),
): Suggestion[] {
  const byPriority = sugs
    .filter((s) => !sentKeys.has(s.dedupeKey)).sort((a, b) => b.priority - a.priority || a.dedupeKey.localeCompare(b.dedupeKey));
  const exempt = byPriority.filter((s) => s.exempt);
  const room = Math.max(0, 1 - alreadySentTodayNonExempt);
  return [...exempt, ...byPriority.filter((s) => !s.exempt).slice(0, room)];
}
