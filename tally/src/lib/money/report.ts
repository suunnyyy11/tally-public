import { monthKey } from './dates';
import type { Category, Month, Tx } from './types';

/** A transaction plus the Gmail message it was read from (null for typed-in rows and SMS). */
export type ReportRow = Tx & { gmailId: string | null };

export type Report = {
  /** Every purchase in the month at its full price, refunded or not. */
  grossPaise: number;
  /** What the month actually cost: gross less refunds, cancellations and reversals. */
  netPaise: number;
  byCategory: { categoryId: string; name: string; paise: number }[];
  byMethod: { method: string; paise: number }[];
  topMerchants: { merchant: string; paise: number; count: number }[];
  /** Every purchase in the month, for the table. */
  spends: ReportRow[];
  refunds: ReportRow[];
  /** Purchases that came to nothing: cancelled, refunded in full, or a reversed test charge. */
  zeroNet: ReportRow[];
  cashOut: ReportRow[];
  unclear: ReportRow[];
  /** Purchases seen only on a shop's receipt, with no bank or card alert. */
  unconfirmed: ReportRow[];
};

export const NO_METHOD = 'Not named';
export const TYPED_IN = 'Typed in';

export function methodOf(t: Tx): string {
  if (t.paymentMethod?.trim()) return t.paymentMethod.trim();
  return t.source === 'quick' ? TYPED_IN : NO_METHOD;
}

function addTo(map: Map<string, number>, key: string, paise: number) {
  map.set(key, (map.get(key) ?? 0) + paise);
}

export function buildReport(rows: ReportRow[], categories: Category[], m: Month): Report {
  const key = monthKey(m);
  const inMonth = rows.filter((t) => t.date.startsWith(key));
  const spends = inMonth.filter((t) => t.kind === 'spend');
  const counted = spends.filter((t) => t.status === 'active' && t.countedPaise > 0);

  const cat = new Map<string, number>();
  const method = new Map<string, number>();
  const merchant = new Map<string, { paise: number; count: number }>();
  for (const t of counted) {
    addTo(cat, t.categoryId, t.countedPaise);
    addTo(method, methodOf(t), t.countedPaise);
    const name = t.merchant.trim() || 'Unknown';
    const cur = merchant.get(name) ?? { paise: 0, count: 0 };
    merchant.set(name, { paise: cur.paise + t.countedPaise, count: cur.count + 1 });
  }
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const byDate = (a: ReportRow, b: ReportRow) => b.date.localeCompare(a.date);

  return {
    grossPaise: spends.reduce((s, t) => s + t.amountPaise, 0),
    netPaise: counted.reduce((s, t) => s + t.countedPaise, 0),
    byCategory: [...cat]
      .map(([categoryId, paise]) => ({ categoryId, name: names.get(categoryId) ?? 'Other', paise }))
      .sort((a, b) => b.paise - a.paise),
    byMethod: [...method].map(([m2, paise]) => ({ method: m2, paise })).sort((a, b) => b.paise - a.paise),
    topMerchants: [...merchant]
      .map(([name, v]) => ({ merchant: name, ...v }))
      .sort((a, b) => b.paise - a.paise || a.merchant.localeCompare(b.merchant))
      .slice(0, 10),
    spends: [...spends].sort(byDate),
    refunds: inMonth.filter((t) => t.kind === 'refund' || t.kind === 'cashback').sort(byDate),
    zeroNet: spends.filter((t) => t.status === 'refunded' || t.countedPaise === 0).sort(byDate),
    cashOut: inMonth.filter((t) => t.kind === 'cash_out').sort(byDate),
    unclear: inMonth.filter((t) => t.needsCheck).sort(byDate),
    unconfirmed: spends.filter((t) => t.status === 'active' && t.hasAlert === false).sort(byDate),
  };
}

export function gmailLink(gmailId: string): string {
  return `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(gmailId)}`;
}

function cell(v: string): string {
  // Quote every cell; a leading = + - @ would run as a formula in a spreadsheet, so it gets a ' in front.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
}

const rupees = (p: number) => (p / 100).toFixed(2);

export function reportCsv(rows: ReportRow[], categories: Category[]): string {
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const head = ['Date', 'Merchant', 'Amount (INR)', 'Counted (INR)', 'Category', 'Type', 'Paid with', 'Notes', 'Email'];
  const lines = rows.map((t) => {
    const notes = [
      t.status === 'refunded' || (t.kind === 'spend' && t.countedPaise === 0) ? 'Zero-net' : '',
      t.kind === 'spend' && t.hasAlert === false ? 'Unconfirmed: no payment alert' : '',
      t.needsCheck ? `Unclear: ${t.checkReason ?? 'Not sure'}` : '',
    ].filter(Boolean).join('; ');
    return [
      t.date, t.merchant, rupees(t.amountPaise), rupees(t.countedPaise), names.get(t.categoryId) ?? '',
      t.kind.replace('_', ' '), methodOf(t), notes, t.gmailId ? gmailLink(t.gmailId) : '',
    ].map(cell).join(',');
  });
  return [head.map(cell).join(','), ...lines].join('\r\n') + '\r\n';
}
