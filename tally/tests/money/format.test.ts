import { describe, it, expect } from 'vitest';
import { formatINR, parseAmountToPaise } from '@/lib/money/format';

describe('formatINR', () => {
  it('uses Indian grouping and hides zero paise', () => {
    expect(formatINR(12000000)).toBe('₹1,20,000');
    expect(formatINR(129900)).toBe('₹1,299');
    expect(formatINR(0)).toBe('₹0');
    expect(formatINR(-0)).toBe('₹0');
  });
  it('shows paise only when non-zero', () => {
    expect(formatINR(4950)).toBe('₹49.50');
    expect(formatINR(4905)).toBe('₹49.05');
  });
  it('handles negatives', () => {
    expect(formatINR(-4950)).toBe('-₹49.50');
  });
});

describe('parseAmountToPaise', () => {
  it('parses valid input', () => {
    expect(parseAmountToPaise('1,299')).toEqual({ ok: true, paise: 129900 });
    expect(parseAmountToPaise('₹ 1299.5')).toEqual({ ok: true, paise: 129950 });
    expect(parseAmountToPaise('1000000')).toEqual({ ok: true, paise: 100000000 });
  });
  it('rejects invalid input', () => {
    for (const bad of ['0', '-50', 'abc', '', '10000001', '12.345']) {
      expect(parseAmountToPaise(bad).ok).toBe(false);
    }
  });
});
