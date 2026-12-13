import { describe, expect, it } from 'vitest';
import { cleanBody } from '@/lib/ingest/clean';
import { parseDate, parseEmail } from '@/lib/ingest/parsers';
import type { RawEmail } from '@/lib/ingest/types';

// Sample emails in each sender's real layout, with made-up names, numbers and references.
const CATS = ['Food delivery', 'Groceries', 'Transport', 'Shopping', 'Going out', 'Bills', 'Subscriptions', 'People', 'Other', 'Income'];
const mail = (from: string, subject: string, text: string, date = '2026-11-06'): RawEmail => ({
  gmailId: 'g1', from, subject, date, text, html: null,
});
/** What the sync hands the readers: the cleaned body. */
const read = (e: RawEmail) => parseEmail(e, cleanBody(e), CATS);

const pad = ' '.repeat(40);
const axisUpi = (dir: 'Debited' | 'Credited', amount: string, info: string) =>
  [
    `${pad}06-11-2026`, '', `${pad}Dear Test User,`, '', `${pad}Here's the summary of your transaction:`, '',
    `${pad}${pad}Amount ${dir}:`, '', `${pad}${pad}INR ${amount}`, '', `${pad}${pad}Account Number:`, '', `${pad}${pad}XX4321`, '',
    `${pad}${pad}Date & Time:`, '', `${pad}${pad}06-11-26, 16:53:02 IST`, '', `${pad}${pad}Transaction Info:`, '', `${pad}${pad}${info}`,
    ...Array(30).fill(pad), `${pad}If this transaction was not initiated by you:`, `${pad}****This is a system generated communication`,
  ].join('\n');

describe('bank alerts', () => {
  it('HDFC card spend', () => {
    const e = mail(
      'HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>', 'A payment was made using your Credit Card',
      '| Dear Customer, Greetings from HDFC Bank. We would like to inform you that *Rs. 118.00* has been debited from your HDFC Bank Credit Card ending *9999* towards *Zepto* on *01 Nov, 2026 at 13:28:08*. To check your available balance ... *(This is a system-generated email.Please do not reply)* |',
    );
    expect(read(e)).toMatchObject({
      parser: 'hdfc-card-spend',
      x: { kind: 'debit', amount_rupees: 118, merchant: 'Zepto', date: '2026-11-01', last4: '9999', category: 'Groceries', payment_method: 'HDFC credit card ••9999' },
    });
  });
  it('HDFC card charge without OTP', () => {
    const e = mail(
      'alerts@hdfcbank.bank.in', 'A charge just happened on your Credit Card without OTP',
      'Dear Customer, Thank you for using your HDFC Bank Card *XX9999* for *Rs. 75.0* at *APPLESERVICES* on *06-11-2026 22:22:54*. *Authorization code:* 012345 ... Please do not reply',
    );
    expect(read(e)).toMatchObject({ parser: 'hdfc-card-no-otp', x: { kind: 'debit', amount_rupees: 75, merchant: 'APPLESERVICES', date: '2026-11-06', category: 'Subscriptions' } });
  });
  it('HDFC autopay notice is skipped: the card alert for the same charge counts', () => {
    const e = mail(
      'alerts@hdfcbank.bank.in', 'View: Account update for your HDFC Bank A/c',
      'Dear Customer, Greetings from HDFC Bank! Your Apple Distribution International Limited bill, set up through E-mandate (Auto payment), has been successfully paid using your HDFC Bank Credit Card ending 9999. Transaction Details: Amount: INR 75.00 Date: 06/11/2026 Mandate ID: AbCdEf To manage your e-Mandates ...',
    );
    expect(read(e)).toMatchObject({
      parser: 'hdfc-card-mandate',
      x: { kind: 'none', is_money_event: false, amount_rupees: 75 },
    });
  });
  it('HDFC card refund', () => {
    const e = mail(
      'alerts@hdfcbank.bank.in', 'A refund was processed to your Credit Card from the merchant',
      'Dear Customer, Greetings from HDFC Bank! A *transaction reversal of Rs. 99.66* has been initiated to your HDFC Bank Credit Card ending *9999* *From Merchant:* ORACLE SINGAPORE *Date Time:* 30 Nov, 2026 at 11:42:52 Please allow up to 48 hours',
    );
    expect(read(e)).toMatchObject({ parser: 'hdfc-card-refund', x: { kind: 'refund', amount_rupees: 99.66, merchant: 'ORACLE SINGAPORE', date: '2026-11-30' } });
  });
  it('Axis UPI to a shop, through the blank-space padding', () => {
    const e = mail('Axis Bank Alerts <alerts@axis.bank.in>', 'INR 50.00 was debited from your A/c no. XX4321.', axisUpi('Debited', '50.00', 'UPI/P2M/600000000001/Kulfi corner shop'));
    expect(read(e)).toMatchObject({
      parser: 'axis-upi',
      x: { kind: 'debit', amount_rupees: 50, merchant: 'Kulfi corner shop', to_person: false, date: '2026-11-06', payment_method: 'Axis A/c ••4321 (UPI)' },
    });
  });
  it('Axis UPI money in from a person', () => {
    const e = mail('alerts@axis.bank.in', 'INR 1,000.00 was credited to your A/c.', axisUpi('Credited', '1,000.00', 'UPI/P2A/600000000002/A FRIEND /UBIN/UPI'));
    expect(read(e)).toMatchObject({ parser: 'axis-upi', x: { kind: 'credit', amount_rupees: 1000, merchant: 'A FRIEND', category: null } });
  });
  it('Axis autopay (ECS) debit: the payee is not named, so it is left for you', () => {
    const e = mail(
      'alerts@axis.bank.in', 'Debit transaction alert for Axis Bank A/c',
      '02-11-2026 Dear Test User, Thank you for banking with us. We wish to inform you that your A/c no. XX4321 has been debited with INR 3038.00 on 02-11-2026 12:09:27 IST by ECS/UTIBDE00000000000000/B. To check your available balance, please click here.',
    );
    expect(read(e)).toMatchObject({ parser: 'axis-account-alert', x: { kind: 'debit', amount_rupees: 3038, merchant: null, recurring: true, payment_method: 'Axis A/c ••4321 (autopay)' } });
  });
  it('ICICI card spend with an Indian-grouped limit', () => {
    const e = mail(
      'credit_cards@icici.bank.in', 'Transaction alert for your ICICI Bank Credit Card',
      '| Dear Customer, Your ICICI Bank Credit Card XX8888 has been used for a transaction of INR 2,001.00 on Nov 04, 2026 at 05:33:37. Info: UPPCL. The Available Credit Limit on your card is INR 1,87,999.00 and Total Credit Limit is INR 1,90,000.00.',
    );
    expect(read(e)).toMatchObject({ parser: 'icici-card-spend', x: { kind: 'debit', amount_rupees: 2001, merchant: 'UPPCL', date: '2026-11-04', category: 'Bills' } });
  });
  it('ICICI standing instruction (autopay) charge', () => {
    const e = mail(
      'cards@icici.bank.in', 'Transaction success notification for Standing Instructions on your ICICI Bank Credit Card',
      'We have successfully processed your payment of Rs 2099 towards COURSERA INC, with Standing Instruction AbC123, on 18 November 2026, through your ICICI Bank Credit Card XX8888. Click here to manage',
    );
    expect(read(e)).toMatchObject({ parser: 'icici-card-autopay', x: { kind: 'debit', amount_rupees: 2099, merchant: 'COURSERA INC', date: '2026-11-18', recurring: true } });
  });
  it('ICICI card bill paid is a transfer, not spending', () => {
    const e = mail(
      'credit_cards@icici.bank.in', 'Payment received on your ICICI Bank Credit Card.',
      'Greetings from ICICI Bank! We have received payment of INR 27,311.90 on your ICICI Bank Credit Card account 4000 XXXX XXXX 8888 on 30-Nov-2026. Looking forward',
    );
    expect(read(e)).toMatchObject({ parser: 'icici-card-bill-paid', x: { kind: 'transfer', amount_rupees: 27311.9, date: '2026-11-30' } });
  });
  it('SBI one-line alert ending in "do not reply" is read, not thrown away', () => {
    const e = mail(
      'cbsalerts.sbi@alerts.sbi.bank.in', 'CBSSBI ALERT',
      'Greetings from SBI ! Dear Customer, Your A/C XXXXX123456 has a debit by transfer of Rs 1,500.00 on 11/11/26. Avl Bal Rs 2,090.12.-SBI Please do not reply to this auto generated email.',
    );
    expect(read(e)).toMatchObject({ parser: 'sbi-account', x: { kind: 'debit', amount_rupees: 1500, merchant: null, date: '2026-11-11', payment_method: 'SBI A/c ••3456' } });
  });
  it('CRED card bill payment is a transfer', () => {
    const e = mail(
      'CRED <protect@cred.club>', 'your credit card bill payment was successful',
      'Test, here is your payment confirmation Your credit card payment was successful in 5.3 seconds HDFC Bank •••• 9999 payment details amount paid ₹11,066.00 payment date Nov 30, 2026 credited to card Nov 30, 2026 transaction summary Order ID: ABC123XYZ Payment Method: UPI',
    );
    expect(read(e)).toMatchObject({ parser: 'cred-card-bill-paid', x: { kind: 'transfer', amount_rupees: 11066, merchant: 'HDFC Bank card ••9999 bill', date: '2026-11-30' } });
  });
});

describe('receipts', () => {
  it('Zomato order is named Zomato, whatever the restaurant', () => {
    const e = mail('noreply@zomato.com', 'Your Zomato order from Test Kitchen', '| *ORDER ID: 1234567890 * |\n| Delivered |\n| 1 X Thing |\n| *Total paid - ₹284.36* |');
    expect(read(e)).toMatchObject({ parser: 'zomato-order', x: { kind: 'receipt', amount_rupees: 284.36, merchant: 'Zomato', order_ref: '1234567890', category: 'Food delivery' } });
  });
  it('Swiggy order uses what was actually paid', () => {
    const e = mail('noreply@swiggy.in', 'Your Swiggy order was successfully delivered', 'Order ID: 999000111\n| Egg Curry x1 | | ₹199 |\n| Discount Applied | | - ₹139.30 |\n| Paid Via Bank | | ₹102 |');
    expect(read(e)).toMatchObject({ parser: 'swiggy-order', x: { kind: 'receipt', amount_rupees: 102, merchant: 'Swiggy', order_ref: '999000111' } });
  });
  it('Uber trip', () => {
    const e = mail('Uber Receipts <noreply@uber.com>', 'Your Saturday afternoon trip with Uber', '| Nov 7, 2026 2:34 PM |\n| Total | ₹187.73 |\n| Booking fee | ₹4.99 |\n| Payments |\n| UPI Scan and Pay | ₹187.73 |');
    expect(read(e)).toMatchObject({ parser: 'uber-trip', x: { kind: 'receipt', amount_rupees: 187.73, merchant: 'Uber', date: '2026-11-07', category: 'Transport', payment_method: 'UPI Scan and Pay' } });
  });
  it('Apple receipt names the subscription', () => {
    const e = mail(
      'Apple <no_reply@email.apple.com>', 'Your receipt from Apple.',
      '# Tax Invoice\n\n7 November 2026\n\nOrder ID:\n\nAB12CD34EF\n\nApple Account:\n\ntest@example.com\n\n| | iCloud iCloud+ with 50 GB of storage (Monthly) SAC: 998439 Renews 7 December 2026 | ₹75.00 |\n\nSubtotal\n\n₹63.56\n\nVisa •••• 9999\n\n₹75.00',
    );
    expect(read(e)).toMatchObject({
      parser: 'apple-receipt',
      x: { kind: 'receipt', amount_rupees: 75, merchant: 'iCloud iCloud+ with 50 GB of storage', order_ref: 'AB12CD34EF', cycle: 'monthly', next_renewal: '2026-12-07', category: 'Subscriptions' },
    });
  });
});

describe('not a payment', () => {
  it("Apple's subscription confirmation (the receipt is the charge)", () => {
    expect(read(mail('no_reply@email.apple.com', 'Your Subscription is Confirmed', 'Claude Pro ₹1,999.00/month'))).toMatchObject({
      parser: 'apple-subscription-confirmed', x: { kind: 'none', is_money_event: false },
    });
  });
});

describe('falls back to the AI', () => {
  it('for an unknown sender, a template we have not seen, and SMS', () => {
    expect(read(mail('orders@someshop.in', 'Order placed', 'Total ₹500'))).toBeNull();
    expect(read(mail('alerts@hdfcbank.bank.in', 'Something new', 'A brand new HDFC layout for Rs. 10.00'))).toBeNull();
    expect(read(mail('SMS', 'Rs 50 debited', 'Rs 50 debited from A/c XX1234 to CHAI'))).toBeNull();
  });
  it('for a sender lookalike that is not the bank', () => {
    const body = 'Dear Customer, Thank you for using your HDFC Bank Card XX9999 for Rs. 75.0 at SHOP on 06-11-2026 22:22:54.';
    expect(read(mail('alerts@hdfcbank.bank.in.evil.com', 'x', body))).toBeNull();
    expect(read(mail('alerts@nothdfcbank.bank.in', 'x', body))).toBeNull();
  });
});

describe('parseDate', () => {
  it.each([
    ['01 Nov, 2026 at 13:28', '2026-11-01'], ['Nov 04, 2026', '2026-11-04'], ['06-11-26, 16:53', '2026-11-06'],
    ['11/11/26', '2026-11-11'], ['30-Nov-2026', '2026-11-30'], ['18 November 2026', '2026-11-18'], ['no date', null],
  ])('%s', (s, want) => expect(parseDate(s)).toBe(want));
});

describe('HDFC autopay notice before the charge', () => {
  it('is a renewal reminder, never a purchase', () => {
    const body = 'Dear Customer, Greetings from HDFC Bank! There is an upcoming E-mandate (Auto payment) of INR 75.00 for Apple Distribution International Limited. Amount will be debited from your HDFC Bank Credit Card ending 0000 on 06/11/2026. SI Hub ID: AbC';
    const r = parseEmail(
      { gmailId: 'g', from: 'HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>', subject: 'View: Account update for your HDFC Bank A/c', date: '2026-11-05', text: body, html: null },
      body, ['Subscriptions', 'Other'],
    );
    expect(r).toMatchObject({
      parser: 'hdfc-card-mandate-upcoming',
      x: { kind: 'renewal_reminder', amount_rupees: 75, merchant: 'Apple Distribution International Limited', next_renewal: '2026-11-06' },
    });
  });
});

describe('IRCTC tickets and Amazon Pay refunds', () => {
  const cats = ['Travel', 'Shopping', 'Other'];
  it('reads the total fare, booking date and PNR of an IRCTC ticket', () => {
    const body = [
      '| ----*This is a system generated mail. Please do not reply to this email ID. *---- |',
      '*Dear TEST USER,* Thank you for using the online rail reservation facility. Your booking details are indicated below.',
      '| *PNR No. :* | 1234567890 | *Train No. / Name : * | 11111 / TEST EXP | *Quota : * | GENERAL |',
      '| *Transaction ID : * | 100000000000001 | *Date & Time of Booking : * | 18-Nov-2026 10:10:35 am HRS | *Class : * | THIRD AC |',
      '| *From : * | AAA | *Date of Journey : * | 20-Jan-2027 | *To : * | BBB |',
      'Fare Details (Inclusive of GST)',
      '| *Ticket Fare* | *Convenience Fee* | *Travel Insurance Premium* | *Total Fare* |',
      '| Rs. 1000.00 | Rs. 23.60 | Rs. 0.90 | Rs. 1024.50 * |',
    ].join('\n');
    const r = parseEmail(
      { gmailId: 'g', from: 'ticketadmin@irctc.co.in', subject: 'Booking Confirmation on IRCTC, Train: 11111, 20-Jan-2027, 3A, AAA - BBB', date: '2026-11-18', text: body, html: null },
      body, cats,
    );
    expect(r).toMatchObject({
      parser: 'irctc-ticket',
      x: { kind: 'receipt', amount_rupees: 1024.5, merchant: 'IRCTC', date: '2026-11-18', order_ref: '1234567890', category: 'Travel' },
    });
  });
  const irctc = (fare: string) => [
    '*Dear TEST USER,* Your booking details are indicated below.',
    '| *PNR No. :* | 1234567890 | *Date & Time of Booking : * | 29-Nov-2026 09:00:00 am HRS |',
    'Fare Details (Inclusive of GST)',
    fare,
    '| Passengers 2 | Cancellation charges may apply. Refund amount Rs. 500.00 if cancelled. |',
  ].join('\n');
  const readIrctc = (body: string) => parseEmail(
    { gmailId: 'g', from: 'ticketadmin@irctc.co.in', subject: 'Booking Confirmation on IRCTC, Train: 11111', date: '2026-11-29', text: body, html: null },
    body, cats,
  );
  it('reads the IRCTC total when the ticket has no insurance column', () => {
    const r = readIrctc(irctc('| *Ticket Fare* | *Convenience Fee* | *Total Fare* |\n| Rs. 1000.00 | Rs. 23.60 | Rs. 1023.60 * |'));
    expect(r).toMatchObject({ parser: 'irctc-ticket', x: { amount_rupees: 1023.6, order_ref: '1234567890' } });
  });
  it('leaves an IRCTC fare row whose parts do not add up to the AI', () => {
    const r = readIrctc(irctc('| *Ticket Fare* | *Convenience Fee* | *Total Fare* |\n| Rs. 1000.00 | Rs. 23.60 | Rs. 1500.00 * |'));
    expect(r).toBeNull();
  });
  it('reads an Amazon Pay refund with its order number', () => {
    const body = 'Dear Customer, We are pleased to inform you that the refund of ₹ 500.0 for your order: 400-0000000-0000000, paid via UPI has been successfully credited. Your refund has been credited.';
    const r = parseEmail(
      { gmailId: 'g', from: 'Amazon Pay India <no-reply@amazonpay.in>', subject: 'Update on refund processed for your order', date: '2026-11-22', text: body, html: null },
      body, cats,
    );
    expect(r).toMatchObject({
      parser: 'amazonpay-refund',
      x: { kind: 'refund', amount_rupees: 500, merchant: 'Amazon', order_ref: '400-0000000-0000000', payment_method: 'UPI' },
    });
  });
});

describe('redBus tickets', () => {
  it('reads the ticket price and number', () => {
    const body = [
      '| Ticket Information Delhi-Testpur on Saturday, 07 November 2026 |',
      '| Ticket Number: *TVC000000001* | PNR No: *abc123* |',
      '| Hey Test, Thank you for booking your bus ticket with redBus. |',
      '| Ticket Price |', '| |', '| Rs. 1234.5 (inclusive of GST) |',
      '| Cancellation policy |', '| Before 31st Oct 02:55 PM | 1800(15%) |',
    ].join('\n');
    const r = parseEmail(
      { gmailId: 'g', from: 'redBus <no-reply@redbus.in>', subject: 'redBus Ticket - TVC000000001', date: '2026-11-06', text: body, html: null },
      body, ['Travel', 'Other'],
    );
    expect(r).toMatchObject({
      parser: 'redbus-ticket',
      x: { kind: 'receipt', amount_rupees: 1234.5, merchant: 'redBus', date: '2026-11-06', order_ref: 'TVC000000001', category: 'Travel' },
    });
  });
});
