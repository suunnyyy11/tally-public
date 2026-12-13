import { describe, it, expect } from 'vitest';
import { earliestReadFrom, firstSyncFrom, monthLabel, olderMonth } from '@/lib/ingest/read-from';

describe('how far back Tally reads', () => {
  it('a first sync starts on the 1st of last month', () => {
    expect(firstSyncFrom('2026-12-11')).toBe('2026-11-01');
    expect(firstSyncFrom('2026-12-01')).toBe('2026-11-01');
    expect(firstSyncFrom('2027-01-31')).toBe('2026-12-01');
  });
  it('one more month goes to the 1st of the month before', () => {
    expect(olderMonth('2026-11-01', '2026-12-11')).toBe('2026-10-01');
    expect(olderMonth('2026-01-01', '2026-12-11')).toBe('2025-12-01');
  });
  it('stops at 12 months before this month', () => {
    expect(earliestReadFrom('2026-12-11')).toBe('2025-12-01');
    expect(olderMonth('2026-01-01', '2026-12-11')).toBe('2025-12-01');
    expect(olderMonth('2025-12-01', '2026-12-11')).toBeNull();
  });
  it('names the month', () => {
    expect(monthLabel('2026-10-01')).toBe('October 2026');
  });
});
