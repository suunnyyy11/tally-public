import type { Tx } from '@/lib/money/types';

let n = 0;
export function tx(p: Partial<Tx> & { date: string }): Tx {
  const amountPaise = p.amountPaise ?? 0;
  return {
    id: `t${++n}`,
    amountPaise,
    countedPaise: p.countedPaise ?? amountPaise,
    kind: 'spend',
    status: 'active',
    merchant: 'M',
    categoryId: 'food',
    source: 'quick',
    needsCheck: false,
    note: null,
    ...p,
  };
}
