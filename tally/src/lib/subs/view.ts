import { addDays, formatDayMon } from '@/lib/money/dates';
import { formatINR, parseAmountToPaise } from '@/lib/money/format';
import type { Tx } from '@/lib/money/types';
import { isPriceRise, type SubRow } from '@/lib/suggest/rules';
import { cleanLabel } from '@/lib/text';
import { merchantKey, overlapGroups, yearlyTotal } from './detect';

/** Pure helpers for the Subscriptions tab. "Today" is always an argument. */

export type SubFlag = { kind: 'price' | 'trial' | 'overlap'; text: string; alert: boolean };

const active = (s: SubRow) => s.status !== 'dismissed';

export function subsSummary(subs: SubRow[]): { yearlyPaise: number; monthlyPaise: number; count: number } {
  const live = subs.filter(active);
  const yearlyPaise = yearlyTotal(live);
  return { yearlyPaise, monthlyPaise: Math.round(yearlyPaise / 12), count: live.length };
}

/** Renewals from today through the next 30 days, nearest first. */
export function upcomingRenewals(subs: SubRow[], today: string, days = 30): { sub: SubRow; date: string }[] {
  const last = addDays(today, days);
  return subs
    .filter((s) => active(s) && s.nextRenewal !== null && s.nextRenewal >= today && s.nextRenewal <= last)
    .map((s) => ({ sub: s, date: s.nextRenewal as string }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.sub.name.localeCompare(b.sub.name));
}

function joinNames(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Small labels for one subscription tile. Only a trial about to end is an alert. */
export function subFlags(sub: SubRow, all: SubRow[], today: string): SubFlag[] {
  const flags: SubFlag[] = [];
  if (sub.previousAmountPaise !== null && isPriceRise(sub.amountPaise, sub.previousAmountPaise)) {
    flags.push({ kind: 'price', text: `Price up from ${formatINR(sub.previousAmountPaise)}`, alert: false });
  }
  if (sub.trialEndsOn && sub.trialEndsOn >= today) {
    flags.push({ kind: 'trial', text: `Trial ends ${formatDayMon(sub.trialEndsOn)}`, alert: true });
  }
  const live = all.filter(active);
  const likes = live.map((s) => ({ merchantKey: s.merchantKey, amountPaise: s.amountPaise, cycle: s.cycle, status: s.status }));
  for (const keys of overlapGroups(likes)) {
    if (!keys.includes(sub.merchantKey)) continue;
    const others = keys
      .filter((k) => k !== sub.merchantKey)
      .map((k) => live.find((s) => s.merchantKey === k))
      .filter((s): s is SubRow => s !== undefined)
      .map((s) => cleanLabel(s.name));
    if (others.length > 0) flags.push({ kind: 'overlap', text: `Overlaps with ${joinNames(others)}`, alert: false });
  }
  return flags;
}

/** The transaction for a sub's most recent charge, so its price can link to Home `?tx=`. */
export function lastChargeTxId(sub: SubRow, txs: Tx[]): string | null {
  if (!sub.lastChargedOn) return null;
  const hit = txs.find(
    (t) => t.date === sub.lastChargedOn && t.kind === 'spend' && merchantKey(t.merchant) === sub.merchantKey,
  );
  return hit?.id ?? null;
}

/** True when the text a user typed means the same amount as `paise` ("649.00" equals 64900). */
export function sameAmount(text: string, paise: number): boolean {
  const p = parseAmountToPaise(text);
  if (p.ok) return p.paise === paise;
  // parseAmountToPaise rejects zero, but a zero-amount trial shows "0" and must count as unchanged.
  return paise === 0 && /^0*(\.0{0,2})?$/.test(text.replace(/[₹,\s]/g, '')) && text.trim() !== '';
}
