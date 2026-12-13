import { describe, it, expect } from 'vitest';
import { htmlToText, cleanBody, excerpt } from '@/lib/ingest/clean';
import type { RawEmail } from '@/lib/ingest/types';

const base: RawEmail = { gmailId: 'a', from: 'x@y.com', subject: 's', date: '2026-10-01', text: '', html: null };

describe('htmlToText', () => {
  it('drops style, decodes nbsp, collapses whitespace', () => {
    expect(htmlToText('<p>Rs.&nbsp;1,299</p><style>x</style>')).toBe('Rs. 1,299');
  });
  it('decodes rupee entity and others', () => {
    expect(htmlToText('<div>&#8377;50 &amp; &lt;tax&gt; &quot;ok&quot;</div>')).toBe('₹50 & <tax> "ok"');
  });
  it('keeps table cells apart', () => {
    expect(htmlToText('<table><tr><td>Qty</td><td>1</td><td>1299</td></tr><tr><td>b</td><td>2</td></tr></table>'))
      .toBe('Qty 1 1299\nb 2');
  });
  it('decodes numeric and named entities', () => {
    expect(htmlToText('<p>&#x20B9;5 &#39;a&#39; it&rsquo;s &#8377;7</p>')).toBe("₹5 'a' it\u2019s ₹7");
  });
  it('turns block tags into newlines and drops scripts', () => {
    expect(htmlToText('<script>alert(1)</script><p>a</p><p>b</p>')).toBe('a\nb');
  });
});

describe('cleanBody', () => {
  it('drops everything from the unsubscribe line down', () => {
    const e = { ...base, text: 'Paid ₹100\nThanks\nTo unsubscribe click here\nAddress line\nmore' };
    expect(cleanBody(e)).toBe('Paid ₹100\nThanks');
  });
  it('falls back to html when text is empty', () => {
    expect(cleanBody({ ...base, html: '<p>Hello</p><p>World</p>' })).toBe('Hello\nWorld');
  });
  it('squeezes the blank-space padding of plain-text bank alerts so the payee line survives the cap', () => {
    const pad = ' '.repeat(40);
    const text = [
      `${pad}07-11-2026`, ...Array(200).fill(pad), `${pad}Amount Debited:`, `${pad}${pad}INR 50.00`,
      ...Array(200).fill(`${pad}${pad}`), `${pad}Transaction Info:`, `${pad}${pad}UPI/P2M/667746096280/Shiv singh ice crea`,
    ].join('\n');
    const body = cleanBody({ ...base, text });
    expect(body).toBe('07-11-2026\nAmount Debited:\nINR 50.00\nTransaction Info:\nUPI/P2M/667746096280/Shiv singh ice crea');
    expect(excerpt(body)).toContain('Shiv singh');
  });
  it('caps at 4000 chars', () => {
    expect(cleanBody({ ...base, text: 'a'.repeat(9000) }).length).toBe(4000);
  });
});

describe('excerpt', () => {
  it('is at most 300 chars', () => {
    expect(excerpt('b'.repeat(1000)).length).toBe(300);
    expect(excerpt('short')).toBe('short');
  });
});

describe('cleanBody: notices at the top and empty plain parts', () => {
  it('keeps a ticket whose first line says "do not reply"', () => {
    const text = [
      '| ----*This is a system generated mail. Please do not reply to this email ID. (1) Call our Customer Care *---- |',
      '| Ticket Confirmation |',
      '*Dear TEST USER,* Thank you for using the online rail reservation facility. Your booking details are indicated below.',
      '| *PNR No. :* | 1234567890 | *Train No. / Name : * | 11111 / TEST EXP | *Quota : * | GENERAL |',
      '| *Transaction ID : * | 100000000000001 | *Date & Time of Booking : * | 18-Nov-2026 10:10:35 am HRS |',
      'Fare Details (Inclusive of GST)',
      '| *Ticket Fare* | *Convenience Fee* | *Travel Insurance Premium* | *Total Fare* |',
      '| Rs. 1000.00 | Rs. 23.60 | Rs. 0.90 | Rs. 1024.50 * |',
    ].join('\n');
    expect(cleanBody({ ...base, text })).toContain('Rs. 1024.50');
  });
  it('keeps a short alert that opens with a "do not reply" notice', () => {
    const text = 'This is a system generated mail. Please do not reply.\nRs 450 debited from A/c XX1234 to Swiggy on 10-12-26';
    expect(cleanBody({ ...base, text })).toContain('Rs 450 debited');
  });
  it('still cuts a footer that comes after the message', () => {
    const e = { ...base, text: 'Paid ₹100 to Shop\nRef 1\nThis is a system generated mail. Please do not reply.\nAddress' };
    expect(cleanBody(e)).toBe('Paid ₹100 to Shop\nRef 1');
  });
  it('reads the HTML when the plain part is only a placeholder', () => {
    const e = {
      ...base,
      text: 'Default email text body',
      html: '<p>Dear Customer, the refund of &#8377; 500.0 for your order: 400-0000000-0000000, paid via UPI has been successfully credited.</p>',
    };
    expect(cleanBody(e)).toContain('refund of ₹ 500.0');
  });
});
