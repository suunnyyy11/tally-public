import { MONTHS_LONG } from '@/lib/money/dates';

/** How many months back (before this month) a user may ask Tally to read. */
export const MAX_MONTHS_BACK = 12;

function monthStart(y: number, m: number): string {
  const d = new Date(Date.UTC(y, m, 1));
  return d.toISOString().slice(0, 10);
}
const ym = (date: string) => [Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1] as const;

/** Where a first sync starts: the 1st of last month (IST date in, YYYY-MM-DD out). */
export function firstSyncFrom(today: string): string {
  const [y, m] = ym(today);
  return monthStart(y, m - 1);
}

/** The earliest date a user may ask for. */
export function earliestReadFrom(today: string): string {
  const [y, m] = ym(today);
  return monthStart(y, m - MAX_MONTHS_BACK);
}

/** The 1st of the month before `readFrom`'s month, or null when that is past the limit. */
export function olderMonth(readFrom: string, today: string): string | null {
  const [y, m] = ym(readFrom);
  const next = monthStart(y, m - 1);
  return next < earliestReadFrom(today) ? null : next;
}

/** Every month start a user may move back to from `readFrom`, newest first (empty at the limit). */
export function olderMonths(readFrom: string, today: string): string[] {
  const out: string[] = [];
  for (let next = olderMonth(readFrom, today); next; next = olderMonth(next, today)) out.push(next);
  return out;
}

/** "October 2026" for a YYYY-MM-DD date. */
export function monthLabel(date: string): string {
  const [y, m] = ym(date);
  return `${MONTHS_LONG[m]} ${y}`;
}
