import type { Month } from './types';

const istFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function toISTDate(instant: Date): string {
  return istFormat.format(instant); // en-CA => YYYY-MM-DD
}

export function todayIST(now: Date = new Date()): string {
  return toISTDate(now);
}

export function monthOf(date: string): Month {
  return { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) };
}

export function daysInMonth(m: Month): number {
  return new Date(Date.UTC(m.year, m.month, 0)).getUTCDate();
}

export function daysLeftInclusive(today: string): number {
  return daysInMonth(monthOf(today)) - Number(today.slice(8, 10)) + 1;
}

/** The n months before the month of `today`, most recent first. */
export function lastCompleteMonths(today: string, n: number): Month[] {
  const { year, month } = monthOf(today);
  const out: Month[] = [];
  for (let i = 1; i <= n; i++) {
    const idx = year * 12 + (month - 1) - i;
    out.push({ year: Math.floor(idx / 12), month: (idx % 12) + 1 });
  }
  return out;
}

export function monthKey(m: Month): string {
  return `${m.year}-${String(m.month).padStart(2, '0')}`;
}

export const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** Calendar-date arithmetic on YYYY-MM-DD strings (no time zone involved). */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "9 Dec" */
export function formatDayMon(date: string): string {
  return `${Number(date.slice(8, 10))} ${MONTHS_SHORT[Number(date.slice(5, 7)) - 1]}`;
}

const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Fri 12 Dec" */
export function formatWeekdayDayMon(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  return `${WEEKDAYS_SHORT[dow]} ${formatDayMon(date)}`;
}

/** "7–13 Dec 2026", "30 Nov – 6 Dec 2026", "29 Dec 2026 – 4 Jan 2027" for two IST calendar dates. */
export function formatDateRange(start: string, end: string): string {
  const d = (s: string) => Number(s.slice(8, 10));
  const mon = (s: string) => MONTHS_SHORT[Number(s.slice(5, 7)) - 1];
  const y = (s: string) => s.slice(0, 4);
  if (start === end) return `${d(start)} ${mon(start)} ${y(start)}`;
  if (y(start) !== y(end)) return `${d(start)} ${mon(start)} ${y(start)} – ${d(end)} ${mon(end)} ${y(end)}`;
  if (mon(start) !== mon(end)) return `${d(start)} ${mon(start)} – ${d(end)} ${mon(end)} ${y(end)}`;
  return `${d(start)}–${d(end)} ${mon(end)} ${y(end)}`;
}
