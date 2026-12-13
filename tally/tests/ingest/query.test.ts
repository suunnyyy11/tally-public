import { describe, it, expect } from 'vitest';
import { gmailQuery } from '@/lib/ingest/query';

describe('gmailQuery', () => {
  it('uses the after date and sender domains', () => {
    const q = gmailQuery('2026-09-11');
    expect(q).toContain('after:2026/09/11');
    expect(q).toContain('from:hdfcbank.net');
    expect(q).toContain('from:makemytrip.com');
    expect(q).toContain('subject:(debited OR credited OR spent');
    expect(q).toMatch(/OR trial\)\) -category:promotions -category:social$/);
  });

  it("leaves out Gmail's Promotions and Social tabs", () => {
    const q = gmailQuery('2026-09-11');
    expect(q).toContain('-category:promotions');
    expect(q).toContain('-category:social');
  });
});

describe('gmailQuery: bank alert addresses', () => {
  it('includes the new .bank.in addresses banks send salary and credit alerts from', () => {
    expect(gmailQuery('2026-11-01')).toContain('from:bank.in ');
  });
});
