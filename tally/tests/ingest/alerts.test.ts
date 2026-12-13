import { describe, it, expect } from 'vitest';
import { readAlert, sourceName } from '@/lib/ingest/alerts';
import type { RawEmail } from '@/lib/ingest/types';

const mail = (from: string, subject: string, text: string): RawEmail => ({ gmailId: 'g', from, subject, date: '2026-11-15', text, html: null });
const read = (e: RawEmail) => readAlert(e, e.text ?? '');

describe('heads-up emails', () => {
  it('a subscription payment that failed', () => {
    expect(read(mail('Netflix <info@account.netflix.com>', 'Your payment was unsuccessful', 'We could not process ₹649 for your membership.'))).toMatchObject({
      kind: 'payment_failed', source: 'Netflix', title: 'Netflix: a payment did not go through',
    });
    expect(read(mail('Coursera <no-reply@m.mail.coursera.org>', "There's a problem with your payment", 'Update your card'))).toMatchObject({ kind: 'payment_failed' });
  });
  it('a card bill with its due date and amount', () => {
    const e = mail('HDFC Bank <emailstatements.cards@hdfcbank.net>', 'Your HDFC Bank Credit Card Statement for Nov 2026',
      'Dear Customer, Payment Due Date: 25 Nov, 2026 Total Amount Due: Rs. 12,345.00 Minimum Amount Due: Rs. 620.00');
    expect(read(e)).toEqual({ kind: 'bill_due', title: 'HDFC Bank: payment due', source: 'HDFC Bank', amountPaise: 1234500, dueOn: '2026-11-25' });
  });
  it('an upcoming autopay from the bank', () => {
    const e = mail('ICICI Bank <credit_cards@icicibank.com>', 'Upcoming transaction through Standing Instruction',
      'Your payment of Rs 499.00 towards Spotify will be processed on 18 November 2026 through your ICICI Bank Credit Card XX0000.');
    expect(read(e)).toMatchObject({ kind: 'bill_due', source: 'ICICI Bank', amountPaise: 49900, dueOn: '2026-11-18' });
  });
  it('a card over its limit', () => {
    expect(read(mail('alerts@axis.bank.in', 'Important: card limit alert', 'Your Axis Bank Credit Card XX0000 has exceeded the credit limit.'))).toMatchObject({
      kind: 'over_limit', source: 'Axis Bank',
    });
  });
  it('ordinary alerts, adverts and look-alike senders are not warnings', () => {
    expect(read(mail('alerts@hdfcbank.bank.in', 'You have done a UPI txn', 'Rs.100 debited'))).toBeNull();
    expect(read(mail('offers@hdfcbank.net', 'Pre-approved loan: no payment due till March!', 'Apply now'))).toBeNull();
    expect(read(mail('deals@shop.example.com', 'Your bill is due? Pay later with us', 'due date 25 Nov 2026'))).toBeNull();
    expect(read(mail('alerts@hdfcbank.net.evil.com', 'Payment due date reminder', 'Due date: 25 Nov 2026'))).toBeNull();
    expect(read({ ...mail('SMS', 'x', 'payment failed'), from: 'SMS' })).toBeNull();
  });
});

describe('sourceName', () => {
  it('names banks and shops plainly', () => {
    expect(sourceName('no_reply@email.apple.com')).toBe('Apple');
    expect(sourceName('"Swiggy" <noreply@swiggy.in>')).toBe('Swiggy');
    expect(sourceName('statements@sbicard.com')).toBe('SBI');
  });
});

describe('HDFC upcoming autopay', () => {
  it('shows as an autopay coming up, with its date and amount', () => {
    const e = mail('alerts@hdfcbank.bank.in', 'View: Account update for your HDFC Bank A/c',
      'There is an upcoming E-mandate (Auto payment) of INR 649.00 for NETFLIX. Amount will be debited from your HDFC Bank Credit Card ending 0000 on 12/11/2026. SI Hub ID: X');
    expect(read(e)).toEqual({ kind: 'bill_due', title: 'NETFLIX: autopay coming up', source: 'HDFC Bank', amountPaise: 64900, dueOn: '2026-11-12' });
  });
});
