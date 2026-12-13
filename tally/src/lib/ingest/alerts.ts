import type { RawEmail } from './types';
import { flatten, parseDate, rupees, senderDomain } from './parsers';

/** A warning worth a look, read from an email. Only these fields are kept, never the email itself. */
export type MailAlert = {
  kind: 'payment_failed' | 'over_limit' | 'bill_due';
  title: string;
  /** Who sent it, in plain words ("HDFC Bank", "Netflix"). */
  source: string;
  amountPaise: number | null;
  dueOn: string | null;
};

const BANK_DOMAIN = /(^|\.)((hdfc|icici|axis|kotak|idfc(first)?|yes|indusind|au|federal|rbl)bank\.(com|net|in|co\.in)|[a-z]+\.bank\.in|sbi\.co\.in|sbicard\.com|onlinesbi\.(com|sbi)|americanexpress\.(com|co\.in)|cred\.club)$/;
const BANK_NAMES: [RegExp, string][] = [
  [/hdfc/, 'HDFC Bank'], [/icici/, 'ICICI Bank'], [/axis/, 'Axis Bank'], [/sbi/, 'SBI'], [/kotak/, 'Kotak'],
  [/idfc/, 'IDFC First'], [/indusind/, 'IndusInd'], [/americanexpress/, 'Amex'], [/cred\.club/, 'CRED'],
];

/** "no_reply@email.apple.com" -> "Apple"; a bank's domain -> its name. */
export function sourceName(from: string): string {
  const d = senderDomain(from);
  for (const [re, name] of BANK_NAMES) if (re.test(d)) return name;
  const display = /^\s*"?([^"<@]+?)"?\s*</.exec(from)?.[1]?.trim();
  if (display && !/no.?reply|alerts?|info|notifications?/i.test(display)) return display.slice(0, 40);
  const parts = d.split('.');
  const root = parts.length >= 2 ? parts[parts.length - (/(co|com|net|org)$/.test(parts[parts.length - 2]) ? 3 : 2)] : d;
  return (root ?? d).replace(/^./, (c) => c.toUpperCase()).slice(0, 40);
}

function amountIn(text: string, near: RegExp): number | null {
  const m = new RegExp(`${near.source}[^0-9₹]{0,30}(?:Rs\\.?|INR|₹)\\s*([\\d,]+(?:\\.\\d{1,2})?)`, 'i').exec(text);
  if (!m) return null;
  const r = rupees(m[m.length - 1]);
  return r > 0 && r < 10_000_000 ? Math.round(r * 100) : null;
}

// A failed payment shows in the subject; the body alone is too often a help-page footer.
const FAILED_SUBJECT = /\b(payment|transaction|auto-?debit|autopay|standing instruction|mandate|renewal|subscription)\b[^.]{0,40}\b(failed|unsuccessful|declined|could not be (processed|completed)|was not (processed|completed)|problem|issue)\b|\bupdate (your )?payment (method|details)\b|\bpayment (failed|declined|problem|issue)\b|\bproblem with (your )?payment\b/i;
const OVER_LIMIT = /\b(over ?limit|exceeded (your|the) (credit |card )?limit|crossed (your|the) (credit |card )?limit|beyond (your|the) credit limit)\b/i;
const BILL_DUE = /\b(payment due date|due date|is due on|due by|minimum amount due|total amount due|bill (is )?due|will be (debited|charged|processed) on|upcoming (payment|transaction|debit|charge))\b/i;
const PROMO = /\b(offer|cashback up to|win|apply now|pre-?approved|upgrade|reward points? (worth|expire)|loan)\b/i;

export function readAlert(email: RawEmail, body: string): MailAlert | null {
  if (email.from === 'SMS') return null;
  const subject = email.subject ?? '';
  const text = flatten(`${subject} ${body}`).slice(0, 6000);
  const source = sourceName(email.from);
  const isBank = BANK_DOMAIN.test(senderDomain(email.from));

  if (FAILED_SUBJECT.test(subject)) {
    return { kind: 'payment_failed', title: `${source}: a payment did not go through`, source, amountPaise: amountIn(text, /(amount|of|for)/), dueOn: null };
  }
  if (!isBank || PROMO.test(subject)) return null;
  if (OVER_LIMIT.test(text)) {
    return { kind: 'over_limit', title: `${source}: card is over its limit`, source, amountPaise: null, dueOn: null };
  }
  const upcoming = /upcoming E-?mandate \(Auto ?payment\) of INR ([\d,]+(?:\.\d{1,2})?) for (.+?)\. Amount will be debited .*? on (\d{2}\/\d{2}\/\d{4})/i.exec(text);
  if (upcoming) {
    const r = rupees(upcoming[1]);
    return {
      kind: 'bill_due', title: `${upcoming[2].slice(0, 60)}: autopay coming up`, source,
      amountPaise: r > 0 ? Math.round(r * 100) : null, dueOn: parseDate(upcoming[3]),
    };
  }
  if (BILL_DUE.test(subject) || (/statement/i.test(subject) && BILL_DUE.test(text))) {
    const dueText = /(?:due date|due on|due by|will be (?:debited|charged|processed) on)[^0-9A-Za-z]{0,6}([0-9A-Za-z ,\-/]{6,20})/i.exec(text)?.[1];
    const dueOn = dueText ? parseDate(dueText) : null;
    const amountPaise = amountIn(text, /(total amount due|amount due|minimum amount due|payment of|amount)/);
    return { kind: 'bill_due', title: `${source}: payment due${dueOn ? '' : ' soon'}`, source, amountPaise, dueOn };
  }
  return null;
}
