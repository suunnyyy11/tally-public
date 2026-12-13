import { describe, it, expect } from 'vitest';
import { todayIST, toISTDate, monthOf, daysInMonth, daysLeftInclusive, lastCompleteMonths, addDays, formatDayMon } from '@/lib/money/dates';

describe('IST dates', () => {
  it('todayIST uses Asia/Kolkata, not UTC', () => {
    expect(todayIST(new Date('2026-12-09T18:15:00Z'))).toBe('2026-12-09');
    expect(todayIST(new Date('2026-12-09T19:00:00Z'))).toBe('2026-12-10');
  });
  it('toISTDate', () => {
    expect(toISTDate(new Date('2026-12-31T18:30:00Z'))).toBe('2027-01-01');
  });
  it('monthOf / daysInMonth', () => {
    expect(monthOf('2026-12-09')).toEqual({ year: 2026, month: 12 });
    expect(daysInMonth({ year: 2028, month: 2 })).toBe(29);
    expect(daysInMonth({ year: 2026, month: 2 })).toBe(28);
    expect(daysInMonth({ year: 2026, month: 12 })).toBe(31);
  });
  it('daysLeftInclusive', () => {
    expect(daysLeftInclusive('2026-12-09')).toBe(23);
    expect(daysLeftInclusive('2027-03-31')).toBe(1);
  });
  it('lastCompleteMonths is most recent first and crosses years', () => {
    expect(lastCompleteMonths('2026-12-09', 3)).toEqual([{ year: 2026, month: 11 }, { year: 2026, month: 10 }, { year: 2026, month: 9 }]);
    expect(lastCompleteMonths('2027-01-05', 2)).toEqual([{ year: 2026, month: 12 }, { year: 2026, month: 11 }]);
  });
  it('addDays moves across month and year ends and back', () => {
    expect(addDays('2026-12-09', 1)).toBe('2026-12-10');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-09', -90)).toBe('2026-09-10');
    expect(addDays('2026-12-09', 0)).toBe('2026-12-09');
  });
  it('formatDayMon has no leading zero', () => {
    expect(formatDayMon('2026-12-09')).toBe('9 Dec');
    expect(formatDayMon('2027-01-31')).toBe('31 Jan');
  });
});
