import type { Category } from './types';

/** Categorical slices get one of these 7 colours (validated for CVD on white and #0e0e0e); the rest share grey. */
export const SLICE_COLOURS = 7;

export type Slice = {
  /** Category id, or 'rest' for the grey slice that holds everything past the 7 coloured categories. */
  key: string;
  name: string;
  paise: number;
  /** 0-6 for a coloured category, null for grey. */
  colour: number | null;
};

/**
 * Colour follows the category, never its rank: the first 7 non-system spend categories (by their sort order)
 * keep the same colour in every month and under every filter; "Other" and anything past the 7th are grey.
 */
export function colourSlots(categories: Category[]): Record<string, number | null> {
  const spend = categories.filter((c) => c.kind === 'spend').sort((a, b) => a.sort - b.sort);
  const out: Record<string, number | null> = {};
  let next = 0;
  for (const c of spend) out[c.id] = !c.isSystem && next < SLICE_COLOURS ? next++ : null;
  return out;
}

/**
 * The donut's slices for one month: one per coloured category with spending, largest first, then one grey
 * slice for the rest. Only categories in `include` count (all when null).
 */
export function donutSlices(
  spent: Record<string, number>,
  categories: Category[],
  include: Set<string> | null = null,
): { slices: Slice[]; totalPaise: number } {
  const slots = colourSlots(categories);
  const coloured: Slice[] = [];
  let rest = 0;
  for (const c of categories) {
    if (c.kind !== 'spend') continue;
    const p = spent[c.id] ?? 0;
    if (p <= 0 || (include && !include.has(c.id))) continue;
    const colour = slots[c.id];
    if (colour === null || colour === undefined) rest += p;
    else coloured.push({ key: c.id, name: c.name, paise: p, colour });
  }
  coloured.sort((a, b) => b.paise - a.paise);
  const slices = rest > 0 ? [...coloured, { key: 'rest', name: 'Everything else', paise: rest, colour: null }] : coloured;
  return { slices, totalPaise: slices.reduce((s, x) => s + x.paise, 0) };
}

/** SVG arc path for a donut slice from `a0` to `a1` (radians, 0 = 12 o'clock, clockwise). */
export function arcPath(cx: number, cy: number, r: number, inner: number, a0: number, a1: number): string {
  const pt = (rad: number, a: number) => [cx + rad * Math.sin(a), cy - rad * Math.cos(a)].map((n) => n.toFixed(2)).join(' ');
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M ${pt(r, a0)} A ${r} ${r} 0 ${large} 1 ${pt(r, a1)} L ${pt(inner, a1)} A ${inner} ${inner} 0 ${large} 0 ${pt(inner, a0)} Z`;
}
