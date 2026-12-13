import { describe, it, expect } from 'vitest';
import { arcPath, colourSlots, donutSlices } from '@/lib/money/donut';
import type { Category } from '@/lib/money/types';

const cat = (id: string, sort: number, isSystem = false, kind: 'spend' | 'income' = 'spend'): Category => ({ id, name: id, kind, sort, isSystem });
const CATS = [
  cat('food', 1), cat('groc', 2), cat('trans', 3), cat('shop', 4), cat('out', 5), cat('bills', 6), cat('subs', 7),
  cat('people', 8), cat('other', 9, true), cat('income', 10, true, 'income'),
];

describe('donut slices', () => {
  it('colours follow the category, not its size', () => {
    const slots = colourSlots(CATS);
    expect(slots).toMatchObject({ food: 0, groc: 1, subs: 6, people: null, other: null });
    const { slices } = donutSlices({ groc: 100, food: 500 }, CATS);
    expect(slices.map((s) => [s.key, s.colour])).toEqual([['food', 0], ['groc', 1]]);
  });
  it('folds the 8th category and Other into one grey slice, largest coloured first', () => {
    const { slices, totalPaise } = donutSlices({ food: 100, shop: 300, people: 50, other: 25 }, CATS);
    expect(slices.map((s) => s.key)).toEqual(['shop', 'food', 'rest']);
    expect(slices[2]).toMatchObject({ paise: 75, colour: null });
    expect(totalPaise).toBe(475);
  });
  it('the category filter keeps only the chosen ones', () => {
    const { slices, totalPaise } = donutSlices({ food: 100, shop: 300, other: 25 }, CATS, new Set(['food']));
    expect(slices.map((s) => s.key)).toEqual(['food']);
    expect(totalPaise).toBe(100);
  });
  it('ignores income and empty categories', () => {
    expect(donutSlices({ income: 9999, food: 0 }, CATS)).toEqual({ slices: [], totalPaise: 0 });
  });
  it('draws a large-arc flag only past half a turn', () => {
    expect(arcPath(50, 50, 40, 28, 0, Math.PI / 2)).toContain(' 0 0 1 ');
    expect(arcPath(50, 50, 40, 28, 0, Math.PI * 1.5)).toContain(' 0 1 1 ');
  });
});
