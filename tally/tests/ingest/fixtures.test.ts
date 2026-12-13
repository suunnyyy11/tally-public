import { describe, it, expect } from 'vitest';
import { cleanBody } from '@/lib/ingest/clean';
import { loadFixtures } from '../fixtures/emails';

const CATS = ['Food delivery', 'Groceries', 'Transport', 'Shopping', 'Going out', 'Bills', 'Subscriptions', 'People', 'Other', 'Income'];

describe('fixtures', () => {
  const f = loadFixtures();
  it('loads 19 sorted, unique emails in Sept-Dec 2026', () => {
    expect(f).toHaveLength(19);
    expect(new Set(f.map((x) => x.raw.gmailId)).size).toBe(19);
    const dates = f.map((x) => x.raw.date);
    expect([...dates].sort()).toEqual(dates);
    for (const d of dates) expect(d >= '2026-09-01' && d <= '2026-12-31').toBe(true);
  });
  it('uses default categories only', () => {
    for (const x of f) if (x.expected.category) expect(CATS).toContain(x.expected.category);
  });
  it('keeps pairs consistent', () => {
    const by = (id: string) => f.find((x) => x.raw.gmailId === id)!.expected;
    expect(by('fx-0001').amount_rupees).toBe(by('fx-0002').amount_rupees);
    expect(by('fx-0005').order_ref).toBe(by('fx-0006').order_ref);
    expect(by('fx-0007').order_ref).toBe(by('fx-0008').order_ref);
    expect(by('fx-0009').order_ref).toBe(by('fx-0010').order_ref);
  });
  it('has amount, order ref and last4 visible in the cleaned body', () => {
    for (const { raw, expected: e } of f) {
      if (!e.is_money_event) continue;
      const body = cleanBody(raw);
      if (e.amount_rupees !== null) {
        const n = e.amount_rupees;
        const forms = [
          String(n),
          n.toLocaleString('en-IN'),
          n.toLocaleString('en-US'),
          n.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
          n.toFixed(2),
        ];
        expect(forms.some((x) => body.includes(x)), `${raw.gmailId} amount ${n}`).toBe(true);
      }
      if (e.order_ref) expect(body, raw.gmailId).toContain(e.order_ref);
      if (e.last4) expect(body, raw.gmailId).toContain(e.last4);
    }
  });
});
