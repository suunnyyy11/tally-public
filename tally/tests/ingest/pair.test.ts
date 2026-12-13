import { describe, it, expect } from 'vitest';
import { findTransferPairs, senderDomain, type PairCandidate } from '@/lib/ingest/pair';

const out = (id: string, date: string, paise: number, senders = ['hdfcbank.bank.in']): PairCandidate => ({ id, kind: 'spend', date, amountPaise: paise, senders });
const inn = (id: string, date: string, paise: number, senders = ['axis.bank.in']): PairCandidate => ({ id, kind: 'income', date, amountPaise: paise, senders });

describe('pairing moves between your own accounts', () => {
  it('pairs the same amount leaving one bank and arriving in another the same or next day', () => {
    expect(findTransferPairs([out('o', '2026-11-03', 800000), inn('i', '2026-11-04', 800000)])).toEqual([['o', 'i']]);
  });
  it('does not pair two days apart, different amounts, or the same bank', () => {
    expect(findTransferPairs([out('o', '2026-11-01', 800000), inn('i', '2026-11-03', 800000)])).toEqual([]);
    expect(findTransferPairs([out('o', '2026-11-01', 800000), inn('i', '2026-11-01', 800100)])).toEqual([]);
    expect(findTransferPairs([out('o', '2026-11-01', 800000, ['axis.bank.in']), inn('i', '2026-11-01', 800000)])).toEqual([]);
  });
  it('leaves both alone when there are two possible partners', () => {
    expect(findTransferPairs([out('o', '2026-11-01', 500000), inn('a', '2026-11-01', 500000), inn('b', '2026-11-02', 500000)])).toEqual([]);
    expect(findTransferPairs([out('a', '2026-11-01', 500000), out('b', '2026-11-01', 500000), inn('i', '2026-11-01', 500000)])).toEqual([]);
  });
  it('a text message names no bank, so it can pair with either side', () => {
    expect(findTransferPairs([out('o', '2026-11-01', 100000, ['sms']), inn('i', '2026-11-01', 100000)])).toEqual([['o', 'i']]);
  });
  it('reads the bank address out of a sender line', () => {
    expect(senderDomain('Axis Bank Alerts <alerts@axis.bank.in>')).toBe('axis.bank.in');
    expect(senderDomain('alerts@HDFCBANK.bank.in')).toBe('hdfcbank.bank.in');
    expect(senderDomain('SMS')).toBe('sms');
    expect(senderDomain(null)).toBeNull();
  });
});
