import { describe, expect, it } from 'vitest';
import { buildSuggestions, pickNotifications, type Suggestion, type SubRow } from '../../src/lib/suggest/rules';
import type { Budget, Category, Tx } from '../../src/lib/money/types';

const TODAY = '2026-12-10';
let n = 0;
function tx(date: string, merchant: string, rupees: number, over: Partial<Tx> = {}): Tx {
  const paise = Math.round(rupees * 100);
  return {
    id: over.id ?? `t${n++}`, date, amountPaise: paise, countedPaise: paise, kind: 'spend', status: 'active',
    merchant, categoryId: 'food', source: 'email', needsCheck: false, note: null, ...over,
  };
}
function sub(over: Partial<SubRow> = {}): SubRow {
  return {
    id: 's1', merchantKey: 'netflix', name: 'Netflix', amountPaise: 64900, cycle: 'monthly',
    nextRenewal: '2026-12-12', lastChargedOn: '2026-11-12', previousAmountPaise: null,
    trialEndsOn: null, status: 'confirmed', ...over,
  };
}
const CATS: Category[] = [
  { id: 'food', name: 'Food delivery', kind: 'spend', sort: 1, isSystem: false },
  { id: 'shop', name: 'Shopping', kind: 'spend', sort: 2, isSystem: false },
];
function run(over: Partial<Parameters<typeof buildSuggestions>[0]> = {}) {
  return buildSuggestions({ today: TODAY, txs: [], subs: [], budgets: [], categories: CATS, usualByCatToday: null, ...over });
}
const kinds = (s: Suggestion[]) => s.map((x) => x.kind);

describe('renewal', () => {
  it('fires within 3 days, exempt, with templated text', () => {
    const [s] = run({ subs: [sub()] });
    expect(s).toMatchObject({
      kind: 'renewal', dedupeKey: 'renewal:s1:2026-12-12', title: 'Netflix renews in 2 days · ₹649', exempt: true, href: '/subscriptions',
    });
  });
  it('fires on exactly 3 days, not on 4', () => {
    expect(kinds(run({ subs: [sub({ nextRenewal: '2026-12-13' })] }))).toEqual(['renewal']);
    expect(run({ subs: [sub({ nextRenewal: '2026-12-14' })] })).toEqual([]);
  });
  it('says today / tomorrow', () => {
    expect(run({ subs: [sub({ nextRenewal: TODAY })] })[0].title).toBe('Netflix renews today · ₹649');
    expect(run({ subs: [sub({ nextRenewal: '2026-12-11' })] })[0].title).toBe('Netflix renews tomorrow · ₹649');
  });
  it('ignores dismissed subs and past renewals', () => {
    expect(run({ subs: [sub({ status: 'dismissed' })] })).toEqual([]);
    expect(run({ subs: [sub({ nextRenewal: '2026-12-09' })] })).toEqual([]);
    expect(run({ subs: [sub({ nextRenewal: null })] })).toEqual([]);
  });
});

describe('trial', () => {
  it('fires when the trial ends within 3 days, exempt, and replaces the renewal for that date', () => {
    const s = run({ subs: [sub({ lastChargedOn: null, trialEndsOn: '2026-12-12', nextRenewal: '2026-12-12' })] });
    expect(kinds(s)).toEqual(['trial']);
    expect(s[0]).toMatchObject({ dedupeKey: 'trial:s1:2026-12-12', exempt: true });
    expect(s[0].title).toBe('Netflix trial ends in 2 days · ₹649 after');
  });
  it('not flagged when the trial ends in 4 days', () => {
    expect(run({ subs: [sub({ lastChargedOn: null, trialEndsOn: '2026-12-14', nextRenewal: '2026-12-14' })] })).toEqual([]);
  });
});

describe('budgets', () => {
  const budgets: Budget[] = [{ categoryId: 'food', monthlyPaise: 500000 }];
  it('budget100 when spent is over the budget', () => {
    const s = run({ budgets, txs: [tx('2026-12-03', 'Swiggy', 5200)] });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: 'budget100', dedupeKey: 'budget100:food:2026-12', title: 'Food delivery is over budget', exempt: false, href: '/budgets' });
    expect(s[0].body).toContain('₹5,200');
    expect(s[0].body).toContain('₹5,000');
  });
  it('budget80 from 80% up to the budget, and only one of the two', () => {
    const s = run({ budgets, txs: [tx('2026-12-03', 'Swiggy', 4000)] });
    expect(kinds(s)).toEqual(['budget80']);
    expect(s[0].dedupeKey).toBe('budget80:food:2026-12');
    expect(run({ budgets, txs: [tx('2026-12-03', 'Swiggy', 3999)] })).toEqual([]);
    expect(kinds(run({ budgets, txs: [tx('2026-12-03', 'Swiggy', 5000)] }))).toEqual(['budget80']);
  });
  it('ignores spend from other months and refunded rows', () => {
    expect(run({ budgets, txs: [tx('2026-11-30', 'Swiggy', 9000), tx('2026-12-02', 'Swiggy', 9000, { status: 'refunded', countedPaise: 0 })] })).toEqual([]);
  });
});

describe('double charge', () => {
  it('same merchant, same amount, two email rows within 2 days', () => {
    const a = tx('2026-12-08', 'Zomato', 349, { id: 'a' });
    const b = tx('2026-12-10', 'ZOMATO', 349, { id: 'b' });
    const s = run({ txs: [b, a] });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: 'double_charge', dedupeKey: 'double:a:b', exempt: false });
  });
  it('a double charge whose second row is older than 7 days is not reported', () => {
    expect(run({ txs: [tx('2026-12-01', 'Zomato', 349), tx('2026-12-02', 'Zomato', 349)] })).toEqual([]);
  });
  it('not flagged: 3 days apart, different amount, or a quick-add row', () => {
    expect(run({ txs: [tx('2026-12-06', 'Zomato', 349), tx('2026-12-09', 'Zomato', 349)] })).toEqual([]);
    expect(run({ txs: [tx('2026-12-09', 'Zomato', 349), tx('2026-12-10', 'Zomato', 350)] })).toEqual([]);
    expect(run({ txs: [tx('2026-12-09', 'Zomato', 349), tx('2026-12-10', 'Zomato', 349, { source: 'quick' })] })).toEqual([]);
  });
});

describe('unusual', () => {
  const history = [tx('2026-10-01', 'Croma', 1000), tx('2026-10-15', 'Croma', 1000), tx('2026-11-01', 'Croma', 1000)];
  it('fires at 3x the median of 3+ earlier charges', () => {
    const big = tx('2026-12-09', 'Croma', 3000, { id: 'big' });
    const s = run({ txs: [...history, big] });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: 'unusual', dedupeKey: 'unusual:big', exempt: false });
  });
  it('2.9x is not unusual', () => {
    expect(run({ txs: [...history, tx('2026-12-09', 'Croma', 2900)] })).toEqual([]);
  });
  it('needs at least 3 earlier charges', () => {
    expect(run({ txs: [...history.slice(0, 2), tx('2026-12-09', 'Croma', 5000)] })).toEqual([]);
  });
  it('uses the average of the middle two for an even count', () => {
    const even = [tx('2026-09-01', 'Croma', 1000), tx('2026-10-01', 'Croma', 1000), tx('2026-10-15', 'Croma', 2000), tx('2026-11-01', 'Croma', 2000)]; // median 1500
    expect(run({ txs: [...even, tx('2026-12-09', 'Croma', 4400)] })).toEqual([]);
    expect(kinds(run({ txs: [...even, tx('2026-12-09', 'Croma', 4500)] }))).toEqual(['unusual']);
  });
  it('needs an absolute excess of Rs 200 over the median', () => {
    const cheap = [tx('2026-10-01', 'Chai', 50), tx('2026-10-15', 'Chai', 50), tx('2026-11-01', 'Chai', 50)];
    expect(run({ txs: [...cheap, tx('2026-12-09', 'Chai', 150)] })).toEqual([]); // 3x but only Rs 100 over
    expect(kinds(run({ txs: [...cheap, tx('2026-12-09', 'Chai', 250)] }))).toEqual(['unusual']);
  });
  it('does not alert on old purchases', () => {
    expect(run({ txs: [...history, tx('2026-11-20', 'Croma', 9000)] })).toEqual([]);
  });
});

describe('pace', () => {
  const usual = { food: 200000 };
  it('fires at 1.25x usual-by-today and Rs 500 over', () => {
    const s = run({ usualByCatToday: usual, txs: [tx('2026-12-05', 'Swiggy', 2600)] });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: 'pace', dedupeKey: 'pace:food:2026-12', exempt: false });
  });
  it('1.2x is not flagged, nor under Rs 500 over', () => {
    expect(run({ usualByCatToday: usual, txs: [tx('2026-12-05', 'Swiggy', 2400)] })).toEqual([]);
    expect(run({ usualByCatToday: { food: 100000 }, txs: [tx('2026-12-05', 'Swiggy', 1400)] })).toEqual([]);
  });
  it('skipped when the category has a budget, and when usual is unknown', () => {
    const t = [tx('2026-12-05', 'Swiggy', 2600)];
    expect(kinds(run({ usualByCatToday: usual, txs: t, budgets: [{ categoryId: 'food', monthlyPaise: 900000 }] }))).toEqual([]);
    expect(run({ usualByCatToday: null, txs: t })).toEqual([]);
  });
});

describe('price rise', () => {
  it('fires at +5% and at least Rs 10', () => {
    const s = run({ subs: [sub({ nextRenewal: '2027-01-12', amountPaise: 79900, previousAmountPaise: 64900 })] });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: 'price_rise', dedupeKey: 'price:s1:79900', exempt: false });
    expect(s[0].title).toBe('Netflix is now ₹799 · was ₹649');
  });
  it('not for a small rise, a rise under Rs 10, or a drop', () => {
    const far = { nextRenewal: '2027-01-12' };
    expect(run({ subs: [sub({ ...far, amountPaise: 66000, previousAmountPaise: 64900 })] })).toEqual([]); // 1.7%
    expect(run({ subs: [sub({ ...far, amountPaise: 10900, previousAmountPaise: 10000 })] })).toEqual([]); // 9% but Rs 9
    expect(run({ subs: [sub({ ...far, amountPaise: 49900, previousAmountPaise: 64900 })] })).toEqual([]);
    expect(run({ subs: [sub({ ...far, amountPaise: 79900, previousAmountPaise: 64900, status: 'dismissed' })] })).toEqual([]);
  });
});

describe('overlap', () => {
  const subs = [
    sub({ id: 'n', merchantKey: 'netflix', name: 'Netflix', nextRenewal: '2027-01-12' }),
    sub({ id: 'h', merchantKey: 'hotstar', name: 'Hotstar', amountPaise: 29900, nextRenewal: '2027-01-15' }),
  ];
  it('flags two services that do the same job, with a stable key', () => {
    const s = run({ subs });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: 'overlap', dedupeKey: 'overlap:hotstar,netflix', exempt: false });
    expect(s[0].title).toBe('Netflix and Hotstar overlap');
    expect(run({ subs: [...subs].reverse() })[0].dedupeKey).toBe('overlap:hotstar,netflix');
  });
  it('one service alone does not overlap', () => {
    expect(run({ subs: [subs[0]] })).toEqual([]);
  });
});

describe('ordering and stability', () => {
  it('orders by priority and is identical across runs', () => {
    const input = {
      subs: [sub(), sub({ id: 'p', merchantKey: 'gym', name: 'Gym', nextRenewal: '2027-01-20', amountPaise: 150000, previousAmountPaise: 100000 })],
      budgets: [{ categoryId: 'food', monthlyPaise: 500000 }],
      txs: [tx('2026-12-03', 'Swiggy', 5200)],
    };
    const a = run(input);
    expect(kinds(a)).toEqual(['renewal', 'budget100', 'price_rise']);
    expect(run(input)).toEqual(a);
    expect(a.map((x) => x.dedupeKey)).toEqual(run(input).map((x) => x.dedupeKey));
  });
  it('no NaN or undefined in any text', () => {
    const s = run({ subs: [sub()], budgets: [{ categoryId: 'ghost', monthlyPaise: 100 }], txs: [tx('2026-12-03', 'X', 5)] });
    for (const x of s) expect(`${x.title} ${x.body}`).not.toMatch(/NaN|undefined|null/);
  });
});

describe('pickNotifications', () => {
  const mk = (i: number, exempt: boolean, priority: number): Suggestion => ({
    kind: exempt ? 'renewal' : 'pace', dedupeKey: `k${i}`, title: 't', body: 'b', href: null, priority, exempt,
  });
  const sugs = [mk(1, false, 50), mk(2, false, 90), mk(3, true, 100), mk(4, false, 70), mk(5, false, 60)];
  it('0 sent: all exempt plus the single best non-exempt', () => {
    const out = pickNotifications(sugs, 0);
    expect(out.map((s) => s.dedupeKey).sort()).toEqual(['k2', 'k3']);
  });
  it('1 already sent: only exempt', () => {
    expect(pickNotifications(sugs, 1).map((s) => s.dedupeKey)).toEqual(['k3']);
    expect(pickNotifications(sugs, 3).map((s) => s.dedupeKey)).toEqual(['k3']);
  });
  it('skips already-sent keys before splitting, so the next best is picked', () => {
    const out = pickNotifications(sugs, 0, new Set(['k2', 'k3']));
    expect(out.map((s) => s.dedupeKey)).toEqual(['k4']);
  });
  it('does not mutate its input', () => {
    const copy = sugs.map((s) => s.dedupeKey);
    pickNotifications(sugs, 0);
    expect(sugs.map((s) => s.dedupeKey)).toEqual(copy);
  });
});
