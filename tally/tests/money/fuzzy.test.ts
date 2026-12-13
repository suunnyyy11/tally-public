import { describe, it, expect } from 'vitest';
import { closestName, editDistance } from '@/lib/money/fuzzy';

const NAMES = ['Swiggy', 'Zomato', 'Croma', 'Amazon', 'UPI to Ravi K', 'PVR Cinemas', 'Zepto'];

describe('closestName', () => {
  it('finds the shop a small slip meant', () => {
    expect(closestName('chroma', NAMES)).toBe('Croma');
    expect(closestName('swigy', NAMES)).toBe('Swiggy');
    expect(closestName('zomatto', NAMES)).toBe('Zomato');
    expect(closestName('amazno', NAMES)).toBe('Amazon');
    expect(closestName('cinema', NAMES)).toBe('PVR Cinemas');
    expect(closestName('ravii', NAMES)).toBe('UPI to Ravi K');
  });
  it('does not guess for short words or far-off ones', () => {
    expect(closestName('pvr', NAMES)).toBeNull();
    expect(closestName('flipkart', NAMES)).toBeNull();
    expect(closestName('', NAMES)).toBeNull();
  });
  it('on a tie, the first (most used) name wins', () => {
    expect(closestName('zepta', ['Zepto', 'Zepta Labs'])).toBe('Zepta Labs');
    expect(closestName('zeptq', ['Zepto', 'Zeptz'])).toBe('Zepto');
  });
});

describe('editDistance', () => {
  it('counts swaps as one', () => {
    expect(editDistance('amazno', 'amazon')).toBe(1);
    expect(editDistance('croma', 'chroma')).toBe(1);
  });
});
