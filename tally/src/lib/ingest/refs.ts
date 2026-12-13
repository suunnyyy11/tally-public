import type { Extraction } from './extract';

/**
 * The bank's 12-digit UPI reference, only when it follows a label (UPI, Ref, Ref No, Refno, RRN).
 * A bare 12-digit number could be anything (a phone number, an account), so it is never taken.
 */
export function upiRef(text: string): string | null {
  const m = /\b(?:upi|ref(?:erence)?|rrn)(?:[\s.:#-]*(?:ref(?:erence)?|no|number|id|txn))*[\s.:#/-]*(?:P2[AM]\/)?(\d{12})(?!\d)/i.exec(text);
  return m ? m[1] : null;
}

const BARE_NUMBER = /^\d+$/;
const TWELVE_DIGITS = /^\d{12}$/;
/** Sender addresses of banks (an SMS is always from a bank: SMS_SENDER). */
const BANK_SENDER = /bank|sbi\.co\.in|kotak\.com|indusind|^sms$/i;
/** Wording only bank alerts use. */
const BANK_WORDING = /\ba\/c\b|\ba\/c no\b|debited from|\bupi ref\b|\brrn\b/i;

function senderAddress(from: string): string {
  const m = /<([^>]+)>/.exec(from);
  return (m ? m[1] : from).trim();
}

/** True for a bank's alert (by sender or by wording), false for a merchant's email. */
export function isBankAlert(from: string, text: string): boolean {
  return BANK_SENDER.test(senderAddress(from)) || BANK_WORDING.test(text);
}

/**
 * Bank, UPI, RRN and IMPS reference numbers are not merchant order numbers: a bank alert that carried one
 * as `order_ref` would veto the merge with the merchant's receipt (different order refs = different purchases).
 * - The ref to plan with is `given` (an SMS's parsed ref), else the labelled 12-digit ref found in `text`.
 * - An `order_ref` equal to that ref moves to the UPI ref, on any message.
 * - On a bank alert, a bare-number `order_ref` is a bank ref: exactly 12 digits becomes the UPI ref (when none
 *   was found), anything else is dropped. A merchant's email keeps its number: it is a real order number.
 */
export function normaliseRefs(
  x: Extraction,
  text: string,
  given: string | null = null,
  from = '',
): { x: Extraction; upiRef: string | null } {
  const ref = given ?? upiRef(text);
  const raw = x.order_ref?.trim() || null;
  if (raw === null) return { x: x.order_ref === null ? x : { ...x, order_ref: null }, upiRef: ref };
  const digits = raw.replace(/[\s-]/g, '');
  if (ref !== null && digits === ref) return { x: { ...x, order_ref: null }, upiRef: ref };
  if (BARE_NUMBER.test(digits) && isBankAlert(from, text)) {
    return { x: { ...x, order_ref: null }, upiRef: ref ?? (TWELVE_DIGITS.test(digits) ? digits : null) };
  }
  return { x: raw === x.order_ref ? x : { ...x, order_ref: raw }, upiRef: ref };
}
