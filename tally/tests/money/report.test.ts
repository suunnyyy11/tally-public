import { describe, it, expect } from 'vitest';
import { buildReport, reportCsv, methodOf, type ReportRow } from '@/lib/money/report';
import type { Category } from '@/lib/money/types';
import { tx } from './fixtures';

const CATS: Category[] = [
  { id: 'food', name: 'Food delivery', kind: 'spend', sort: 1, isSystem: false },
  { id: 'shop', name: 'Shopping', kind: 'spend', sort: 2, isSystem: false },
  { id: 'other', name: 'Other', kind: 'spend', sort: 9, isSystem: true },
];
const row = (p: Partial<ReportRow> & { date: string }): ReportRow => ({ gmailId: null, ...tx({ source: 'email', hasAlert: true, ...p }) });
const NOV = { year: 2026, month: 11 };

describe('buildReport', () => {
  const rows: ReportRow[] = [
    row({ id: 'z1', date: '2026-11-02', amountPaise: 40000, merchant: 'Zomato', categoryId: 'food', paymentMethod: 'HDFC credit card ••1111' }),
    row({ id: 'z2', date: '2026-11-09', amountPaise: 20000, merchant: 'Zomato', categoryId: 'food', paymentMethod: 'HDFC credit card ••1111' }),
    // Partly refunded: ₹1,000 bought, ₹300 back.
    row({ id: 'm1', date: '2026-11-05', amountPaise: 100000, countedPaise: 70000, merchant: 'Myntra', categoryId: 'shop' }),
    row({ id: 'r1', date: '2026-11-08', amountPaise: 30000, kind: 'refund', merchant: 'Myntra', categoryId: 'shop' }),
    // Cancelled order: refunded in full.
    row({ id: 'c1', date: '2026-11-06', amountPaise: 50000, countedPaise: 0, status: 'refunded', merchant: 'Croma', categoryId: 'shop' }),
    row({ id: 'atm', date: '2026-11-07', amountPaise: 200000, countedPaise: 0, kind: 'cash_out', merchant: 'ATM', categoryId: 'other' }),
    row({ id: 'u1', date: '2026-11-10', amountPaise: 9900, merchant: 'Apple', categoryId: 'other', hasAlert: false, hasReceipt: true }),
    row({ id: 'q1', date: '2026-11-11', amountPaise: 5000, merchant: 'Unknown', categoryId: 'other', needsCheck: true, checkReason: 'The email does not say who was paid' }),
    row({ id: 't1', date: '2026-11-12', amountPaise: 500000, countedPaise: 0, kind: 'transfer', merchant: 'HDFC card bill', categoryId: 'other' }),
    row({ id: 'oct', date: '2026-10-31', amountPaise: 99999, merchant: 'Zomato', categoryId: 'food' }),
  ];
  const r = buildReport(rows, CATS, NOV);

  it('gross counts every purchase at full price; net takes refunds and cancellations off', () => {
    expect(r.grossPaise).toBe(40000 + 20000 + 100000 + 50000 + 9900 + 5000);
    expect(r.netPaise).toBe(40000 + 20000 + 70000 + 9900 + 5000);
  });
  it('transfers, cash out and other months are not spending', () => {
    expect(r.spends.map((t) => t.id)).not.toContain('t1');
    expect(r.spends.map((t) => t.id)).not.toContain('atm');
    expect(r.spends.map((t) => t.id)).not.toContain('oct');
  });
  it('by category, by payment method and top merchants, largest first', () => {
    expect(r.byCategory).toEqual([
      { categoryId: 'shop', name: 'Shopping', paise: 70000 },
      { categoryId: 'food', name: 'Food delivery', paise: 60000 },
      { categoryId: 'other', name: 'Other', paise: 14900 },
    ]);
    expect(r.byMethod.map((m) => m.method)).toEqual(['Not named', 'HDFC credit card ••1111']);
    expect(r.byMethod[1].paise).toBe(60000);
    expect(r.byMethod.find((m) => m.method === 'Not named')?.paise).toBe(70000 + 9900 + 5000);
    expect(r.topMerchants[0]).toEqual({ merchant: 'Myntra', paise: 70000, count: 1 });
    expect(r.topMerchants[1]).toEqual({ merchant: 'Zomato', paise: 60000, count: 2 });
    expect(r.topMerchants.map((m) => m.merchant)).not.toContain('Croma');
  });
  it('the five sections', () => {
    expect(r.refunds.map((t) => t.id)).toEqual(['r1']);
    expect(r.zeroNet.map((t) => t.id)).toEqual(['c1']);
    expect(r.cashOut.map((t) => t.id)).toEqual(['atm']);
    expect(r.unclear.map((t) => t.id)).toEqual(['q1']);
    expect(r.unconfirmed.map((t) => t.id)).toEqual(['u1']);
  });
  it('top merchants stop at 10', () => {
    const many = Array.from({ length: 14 }, (_, i) => row({ date: '2026-11-03', amountPaise: 1000 + i, merchant: `Shop ${i}` }));
    expect(buildReport(many, CATS, NOV).topMerchants).toHaveLength(10);
  });
});

describe('methodOf', () => {
  it('names typed-in rows and unnamed payments plainly', () => {
    expect(methodOf(tx({ date: '2026-11-01', source: 'quick' }))).toBe('Typed in');
    expect(methodOf(tx({ date: '2026-11-01', source: 'email' }))).toBe('Not named');
    expect(methodOf(tx({ date: '2026-11-01', source: 'email', paymentMethod: ' Axis A/c ••2222 (UPI) ' }))).toBe('Axis A/c ••2222 (UPI)');
  });
});

describe('reportCsv', () => {
  it('one line per row with a header, quoted, with notes and the email link', () => {
    const csv = reportCsv([
      row({ date: '2026-11-02', amountPaise: 28436, merchant: 'Zomato, "Gurgaon"', categoryId: 'food', gmailId: 'abc123', hasAlert: false }),
    ], CATS);
    const [head, line] = csv.trim().split('\r\n');
    expect(head).toBe('"Date","Merchant","Amount (INR)","Counted (INR)","Category","Type","Paid with","Notes","Email"');
    expect(line).toBe('"2026-11-02","Zomato, ""Gurgaon""","284.36","284.36","Food delivery","spend","Not named","Unconfirmed: no payment alert","https://mail.google.com/mail/u/0/#all/abc123"');
  });
  it('a merchant name that looks like a formula cannot run in a spreadsheet', () => {
    expect(reportCsv([row({ date: '2026-11-02', merchant: '=HYPERLINK("x")' })], CATS)).toContain(`"'=HYPERLINK(""x"")"`);
  });
});
