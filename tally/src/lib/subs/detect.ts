import type { Tx } from '../money/types';

/**
 * Subscription detection. Pure and deterministic: "today" is passed in, the clock is never read.
 * Money is integer paise, dates are IST calendar dates (YYYY-MM-DD).
 */

export type Cycle = 'monthly' | 'yearly';
export type SubStatus = 'detected' | 'confirmed' | 'dismissed';

export type DetectedSub = {
  merchantKey: string;
  name: string;
  amountPaise: number;
  cycle: Cycle;
  /** Null for a subscription known only from a trial email (nothing charged yet). */
  lastChargedOn: string | null;
  nextRenewal: string;
  /** The amount before the latest price change; null when the price did not rise by at least ₹1. */
  previousAmountPaise: number | null;
  trialEndsOn: string | null;
};

/** An email extraction of kind trial_start / renewal_reminder (processed_emails.hint). */
export type Hint = {
  merchantKey: string;
  merchant: string;
  amountPaise: number;
  cycle: Cycle | 'none';
  nextRenewal: string | null;
  trialEnds: string | null;
};

const TOLERANCE = 0.1; // amounts within +/-10% are the same price
const MONTHLY_GAP = [26, 35] as const;
const YEARLY_GAP = [350, 380] as const;
const MONTHLY_SKIPPED_GAP = [52, 70] as const; // one missed month
const YEARLY_SKIPPED_GAP = [715, 745] as const; // one missed year
const DAY_AGREE = 3; // days of month within +/-3 (month-end clamp aware)
const MAX_PRICE_JUMP = 2; // a price change may at most double the amount
const DUPLICATE_WINDOW_DAYS = 3; // a repeat charge this soon after the last one is a double charge, not a cycle
const LAPSED_AFTER_DAYS = { monthly: 65, yearly: 400 } as const; // since the last charge
const PRICE_RISE_MIN_PAISE = 100; // ₹1

const NAME_SUFFIXES = new Set(['pvt', 'ltd', 'private', 'limited', 'india', 'inc', 'llc', 'llp', 'corp']);
const TLD = /\.(?:co\.in|com|in|net|org|io)(?![a-z0-9])/g;

/**
 * Stable key for grouping subscription charges: lowercase, trimmed, domain endings and company
 * suffixes ("pvt ltd", "india", ".com") removed, punctuation removed.
 * Deliberately separate from `merchantKey` in lib/merchant.ts (transaction dedup); subscriptions
 * store this key in subscriptions.merchant_key.
 */
export function merchantKey(name: string): string {
  const base = name.toLowerCase().trim().split(' - ')[0].replace(/^www\./, '').replace(TLD, '');
  const tokens = base.split(/[^a-z0-9]+/).filter(Boolean);
  while (tokens.length > 1 && NAME_SUFFIXES.has(tokens[tokens.length - 1])) tokens.pop();
  return tokens.join('');
}

// ---- date helpers (calendar arithmetic on YYYY-MM-DD) ----

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** `date` plus `months`, keeping the day of month but clamping to the end of a shorter month. */
function addMonths(date: string, months: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1;
  const d = Number(date.slice(8, 10));
  const idx = y * 12 + m + months;
  const ty = Math.floor(idx / 12);
  const tm = idx % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return `${ty}-${String(tm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** First renewal on or after `today`, stepping a cycle at a time from the last charge. */
function nextRenewalFrom(last: string, cycle: Cycle, today: string): string {
  const step = cycle === 'monthly' ? 1 : 12;
  let k = 1;
  let next = addMonths(last, k * step);
  while (next < today) next = addMonths(last, ++k * step);
  return next;
}

const within = (gap: number, r: readonly [number, number]) => gap >= r[0] && gap <= r[1];

/** The cycle a gap implies, and whether it spans a skipped cycle (only acceptable at an unchanged price). */
function cycleForGap(gap: number): { cycle: Cycle; skipped: boolean } | null {
  if (within(gap, MONTHLY_GAP)) return { cycle: 'monthly', skipped: false };
  if (within(gap, YEARLY_GAP)) return { cycle: 'yearly', skipped: false };
  if (within(gap, MONTHLY_SKIPPED_GAP)) return { cycle: 'monthly', skipped: true };
  if (within(gap, YEARLY_SKIPPED_GAP)) return { cycle: 'yearly', skipped: true };
  return null;
}

function lastDayOfMonth(date: string): number {
  return new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();
}

/** Days of the month agree within +/-3. A charge clamped to a short month's end agrees with a later day (31st vs 28th/30th). */
function dayAgrees(a: string, b: string): boolean {
  const da = Number(a.slice(8, 10));
  const db = Number(b.slice(8, 10));
  if (Math.abs(da - db) <= DAY_AGREE) return true;
  const [lo, hi] = da < db ? [a, b] : [b, a];
  if (Number(lo.slice(8, 10)) === lastDayOfMonth(lo) && Number(hi.slice(8, 10)) >= Number(lo.slice(8, 10))) return true;
  // Circular distance across the month boundary (30 Jan vs 1 Mar): measured in the earlier month's length.
  const earlier = a < b ? a : b;
  const d = Math.abs(da - db);
  return Math.min(d, lastDayOfMonth(earlier) - d) <= DAY_AGREE;
}

function sameAmount(a: number, b: number): boolean {
  return Math.abs(a - b) <= TOLERANCE * b;
}

// ---- charge chains ----

type Charge = { date: string; amountPaise: number; name: string };
type Chain = { cycle: Cycle | null; charges: Charge[] };

/**
 * Walks one merchant's charges oldest-first and returns the chain that ends latest (ties: longer).
 * A chain needs consecutive charges a cycle apart. Amounts must match within +/-10%, except that a
 * chain with at least two charges may move to a new price (a price change) if the day of month
 * also agrees and the new amount is at most 2x the old. One missed cycle is tolerated at an
 * unchanged price. A chain of only two charges, with no hint, must also agree on day of month.
 */
function bestChain(charges: Charge[], hasHint: boolean): Chain | null {
  const chains: Chain[] = [];
  let cur: Chain | null = null;
  for (const c of charges) {
    if (!cur) {
      cur = { cycle: null, charges: [c] };
      continue;
    }
    const last = cur.charges[cur.charges.length - 1];
    const gap = daysBetween(last.date, c.date);
    if (gap <= DUPLICATE_WINDOW_DAYS && sameAmount(c.amountPaise, last.amountPaise)) continue; // double charge
    const g = cycleForGap(gap);
    const same = sameAmount(c.amountPaise, last.amountPaise);
    const established = cur.charges.length >= 2;
    const priceChange =
      established && !g?.skipped && dayAgrees(last.date, c.date) && c.amountPaise <= MAX_PRICE_JUMP * last.amountPaise;
    const bridgeOk = !g?.skipped || (same && established); // a missed cycle needs 2+ charges before it
    if (g && bridgeOk && (same || priceChange) && (cur.cycle === null || cur.cycle === g.cycle)) {
      cur.cycle = g.cycle;
      cur.charges.push(c);
    } else {
      chains.push(cur);
      cur = { cycle: null, charges: [c] };
    }
  }
  if (cur) chains.push(cur);
  const real = chains.filter((ch) => {
    if (ch.cycle === null) return false;
    if (ch.charges.length > 2 || hasHint) return true;
    return dayAgrees(ch.charges[0].date, ch.charges[1].date);
  });
  if (real.length === 0) return null;
  const endOf = (ch: Chain) => ch.charges[ch.charges.length - 1].date;
  real.sort((a, b) => (endOf(a) === endOf(b) ? b.charges.length - a.charges.length : endOf(a) < endOf(b) ? 1 : -1));
  return real[0];
}

function previousAmount(charges: Charge[]): number | null {
  const latest = charges[charges.length - 1].amountPaise;
  for (let i = charges.length - 2; i >= 0; i--) {
    if (charges[i].amountPaise !== latest) {
      return latest - charges[i].amountPaise >= PRICE_RISE_MIN_PAISE ? charges[i].amountPaise : null;
    }
  }
  return null;
}

function sortCharges(txs: Tx[]): Map<string, Charge[]> {
  const byKey = new Map<string, Charge[]>();
  for (const t of txs) {
    if (t.kind !== 'spend' || t.status !== 'active' || !(t.countedPaise > 0)) continue;
    const key = merchantKey(t.merchant ?? '');
    if (!key) continue;
    const list = byKey.get(key) ?? [];
    list.push({ date: t.date, amountPaise: t.amountPaise, name: t.merchant.trim() });
    byKey.set(key, list);
  }
  for (const list of byKey.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date) || a.amountPaise - b.amountPaise || a.name.localeCompare(b.name));
  }
  return byKey;
}

function hintFor(hints: Hint[]): Map<string, Hint> {
  // Later hints win for scalar fields; a trial end date is kept from whichever hint carries one.
  const out = new Map<string, Hint>();
  for (const h of hints) {
    const key = merchantKey(h.merchant) || h.merchantKey;
    if (!key) continue;
    const prev = out.get(key);
    out.set(key, { ...h, trialEnds: h.trialEnds ?? prev?.trialEnds ?? null, nextRenewal: h.nextRenewal ?? prev?.nextRenewal ?? null });
  }
  return out;
}

export function detectSubscriptions(txs: Tx[], hints: Hint[], today: string): DetectedSub[] {
  const byKey = sortCharges(txs);
  const hintByKey = hintFor(hints);
  const out: DetectedSub[] = [];

  for (const [key, charges] of byKey) {
    const hint = hintByKey.get(key);
    const chain = bestChain(charges, hint !== undefined);
    const lastCharge = charges[charges.length - 1];
    let cycle: Cycle;
    let used: Charge[];
    let nextRenewal: string;

    if (chain) {
      cycle = chain.cycle as Cycle;
      used = chain.charges;
      const last = used[used.length - 1];
      if (daysBetween(last.date, today) > LAPSED_AFTER_DAYS[cycle]) continue;
      nextRenewal = nextRenewalFrom(last.date, cycle, today);
    } else if (hint && hint.cycle !== 'none') {
      // A renewal email names the cycle, so a single charge is enough.
      cycle = hint.cycle;
      used = [lastCharge];
      if (daysBetween(lastCharge.date, today) > LAPSED_AFTER_DAYS[cycle]) continue;
      nextRenewal =
        hint.nextRenewal && hint.nextRenewal >= today ? hint.nextRenewal : nextRenewalFrom(lastCharge.date, cycle, today);
    } else {
      continue;
    }

    const last = used[used.length - 1];
    const trialEndsOn = hint?.trialEnds && hint.trialEnds >= today ? hint.trialEnds : null;
    out.push({
      merchantKey: key,
      name: last.name,
      amountPaise: last.amountPaise,
      cycle,
      lastChargedOn: last.date,
      nextRenewal,
      previousAmountPaise: previousAmount(used),
      trialEndsOn,
    });
  }

  // Trials with no charge yet: the subscription starts when the trial ends.
  for (const [key, h] of hintByKey) {
    if (out.some((s) => s.merchantKey === key)) continue; // its charges already formed a subscription
    if (!h.trialEnds || h.trialEnds < today) continue;
    out.push({
      merchantKey: key,
      name: h.merchant.trim() || key,
      amountPaise: Math.max(0, Math.round(h.amountPaise)),
      cycle: h.cycle === 'yearly' ? 'yearly' : 'monthly',
      lastChargedOn: null,
      nextRenewal: h.trialEnds,
      previousAmountPaise: null,
      trialEndsOn: h.trialEnds,
    });
  }

  return out.sort((a, b) => a.nextRenewal.localeCompare(b.nextRenewal) || a.merchantKey.localeCompare(b.merchantKey));
}

// ---- totals and overlaps ----

export type SubLike = { merchantKey: string; amountPaise: number; cycle: Cycle; status?: SubStatus };

const isActive = (s: SubLike) => s.status !== 'dismissed';

/** What the active subscriptions cost per year, in paise: monthly x 12 plus yearly. */
export function yearlyTotal(subs: SubLike[]): number {
  return subs.filter(isActive).reduce((sum, s) => sum + (s.cycle === 'monthly' ? s.amountPaise * 12 : s.amountPaise), 0);
}

/** Each inner array is one service (alternate names for the same service share an array). */
const OVERLAP_GROUPS: { name: string; services: string[][] }[] = [
  { name: 'video', services: [['netflix'], ['primevideo', 'amazonprime'], ['hotstar', 'jiohotstar'], ['sonyliv'], ['zee5'], ['jiocinema']] },
  { name: 'music', services: [['spotify'], ['youtubemusic', 'youtubepremium'], ['applemusic'], ['gaana'], ['wynk']] },
];

/**
 * Groups of two or more active subscriptions that do the same job. Matches by merchant key prefix;
 * a group is returned as the matching subs' merchant keys, ordered by the group's service order.
 */
export function overlapGroups(subs: SubLike[]): string[][] {
  const active = subs.filter(isActive);
  const result: string[][] = [];
  for (const group of OVERLAP_GROUPS) {
    const matched: string[] = [];
    for (const service of group.services) {
      const hit = active.find((s) => service.some((alias) => s.merchantKey.startsWith(alias)));
      if (hit) matched.push(hit.merchantKey);
    }
    if (matched.length >= 2) result.push(matched);
  }
  return result;
}
