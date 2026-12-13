// Fixed-pattern readers for the bank alerts and receipts whose layout is stable. They run before the AI: a hit
// is exact and free; a miss (a format we have not seen, a changed template) falls back to the AI extractor.
import type { Extraction } from './extract';
import type { RawEmail } from './types';

export type Parsed = { parser: string; x: Extraction };

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

const pad = (n: string) => n.padStart(2, '0');
const year = (y: string) => (y.length === 2 ? `20${y}` : y);

/** A date as Indian banks write it ("01 Nov, 2026", "Nov 04, 2026", "06-11-26", "11/11/26", "30-Nov-2026"), as YYYY-MM-DD. */
export function parseDate(s: string): string | null {
  let m = /\b(\d{1,2})[ -]([A-Za-z]{3,9}),?[ -](\d{4}|\d{2})\b/.exec(s);
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) return `${year(m[3])}-${MONTHS[m[2].slice(0, 3).toLowerCase()]}-${pad(m[1])}`;
  m = /\b([A-Za-z]{3,9}) (\d{1,2}),? (\d{4})\b/.exec(s);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) return `${m[3]}-${MONTHS[m[1].slice(0, 3).toLowerCase()]}-${pad(m[2])}`;
  m = /\b(\d{1,2})[-/](\d{1,2})[-/](\d{4}|\d{2})\b/.exec(s);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return `${year(m[3])}-${pad(m[2])}-${pad(m[1])}`;
  return null;
}

/** "1,87,999.00" -> 187999 */
export function rupees(s: string): number {
  return Number(s.replace(/,/g, ''));
}

/** One line of plain words: markdown links and emphasis, table bars and runs of whitespace removed. */
export function flatten(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function senderDomain(from: string): string {
  const m = /@([^>\s"]+)/.exec(from);
  return (m ? m[1] : from).toLowerCase().replace(/["'>]+$/, '');
}

const fromDomain = (from: string, root: string) => {
  const d = senderDomain(from);
  return d === root || d.endsWith(`.${root}`);
};

/** Shops whose category is clear from the name alone; the user's own merchant rules still win over these. */
const DEFAULT_CATEGORIES: [RegExp, string[]][] = [
  [/\b(zomato|swiggy)\b/i, ['Food delivery']],
  [/\b(zepto|blinkit|bigbasket|instamart|dmart)\b/i, ['Groceries']],
  [/\b(irctc|redbus|makemytrip|goibibo|cleartrip|indigo|air india|akasa|vistara|oyo|booking\.com|airbnb)\b/i, ['Travel', 'Transport']],
  [/\b(uber|ola|rapido|metro|namma yatri)\b/i, ['Transport']],
  [/\b(amazon|myntra|flipkart|ajio|croma|nykaa|meesho)\b/i, ['Shopping']],
  [/\b(apple|netflix|spotify|youtube|google play|coursera|hotstar|prime video|claude|openai|icloud)/i, ['Subscriptions']],
  [/\b(airtel|jio|vodafone|vi |bsnl|uppcl|electricity|bescom|tata power|adani|gas|broadband|act fibernet)\b/i, ['Bills']],
];

export function defaultCategory(merchant: string | null, categoryNames: string[]): string | null {
  if (!merchant) return null;
  for (const [re, names] of DEFAULT_CATEGORIES) {
    if (!re.test(merchant)) continue;
    for (const n of names) {
      const hit = categoryNames.find((c) => c.toLowerCase() === n.toLowerCase());
      if (hit) return hit;
    }
  }
  return null;
}

type Fields = Partial<Extraction> & Pick<Extraction, 'kind' | 'amount_rupees'>;

/** A full extraction from a reader's fields. category: undefined = the default for the shop, null = none. */
function extraction(f: Fields, categoryNames: string[]): Extraction {
  const merchant = f.merchant ? f.merchant.trim() : null;
  const category = f.category === undefined ? defaultCategory(merchant, categoryNames) : f.category;
  return {
    is_money_event: f.kind !== 'none',
    date: null,
    payment_method: null,
    last4: null,
    order_ref: null,
    to_person: false,
    recurring: false,
    cycle: 'none',
    next_renewal: null,
    trial_ends: null,
    confidence: 'high',
    ...f,
    merchant,
    category,
  };
}

type Rule = {
  id: string;
  /** Sender domain (subdomains match too). */
  domain: string;
  subject?: RegExp;
  read: (t: string, email: RawEmail, cats: string[]) => Extraction | null;
};

const AMT = '([\\d,]+(?:\\.\\d+)?)';

/** "UPI/P2M/667746096280/Shiv singh ice crea" -> the payee, and whether it is a person (P2A). */
function upiPayee(info: string): { name: string | null; person: boolean } {
  const m = /^UPI\/(P2[AM])\/\d+\/([^/]+)/i.exec(info.trim());
  if (m) return { name: m[2].trim() || null, person: m[1].toUpperCase() === 'P2A' };
  return { name: null, person: false };
}

const RULES: Rule[] = [
  {
    // IRCTC e-ticket. The fare is the whole booking (ticket, convenience fee, insurance); the PNR is the ref a
    // cancellation refund quotes.
    id: 'irctc-ticket',
    domain: 'irctc.co.in',
    subject: /Booking Confirmation/i,
    read: (t, _e, cats) => {
      // The fare row follows the "Total Fare" header: ticket fare, convenience fee, sometimes insurance, then the
      // total. Its columns vary, so take the run of amounts right after the header; the total is the largest and
      // must equal the sum of the rest. A row that does not add up is left to the AI rather than guessed.
      const at = t.search(/Total Fare/i);
      const row = at === -1 ? null : /^\W*((?:\bRs\.? ?[\d,]+(?:\.\d+)?\W*)+)/.exec(t.slice(at + 'Total Fare'.length));
      const amounts = row ? [...row[1].matchAll(/\bRs\.? ?([\d,]+(?:\.\d+)?)/g)].map((m) => rupees(m[1])) : [];
      const top = amounts.length ? Math.max(...amounts) : 0;
      const rest = amounts.reduce((n, a) => n + a, 0) - top;
      const total = top > 0 && (amounts.length === 1 || Math.abs(rest - top) <= 1) ? top : null;
      const booked = /Date & Time of Booking\s*:?\s*\*?\s*\|?\s*(\d{1,2}-[A-Za-z]{3}-\d{4})/i.exec(t);
      const pnr = /PNR No\.?\s*:?\s*\*?\s*\|?\s*(\d{10})/i.exec(t);
      if (!total) return null;
      return extraction(
        { kind: 'receipt', amount_rupees: total, merchant: 'IRCTC', date: booked ? parseDate(booked[1]) : null, order_ref: pnr?.[1] ?? null },
        cats,
      );
    },
  },
  {
    // redBus ticket. Its "Tax Invoice" email carries no amount (the invoice is a PDF); the ticket email does.
    id: 'redbus-ticket',
    domain: 'redbus.in',
    subject: /redBus Ticket/i,
    read: (t, e, cats) => {
      const price = /Ticket Price\W*Rs\.? ?([\d,]+(?:\.\d+)?)/i.exec(t);
      const tin = /Ticket Number:?\W*([A-Z0-9]{6,})/i.exec(t);
      if (!price) return null;
      return extraction(
        { kind: 'receipt', amount_rupees: rupees(price[1]), merchant: 'redBus', date: e.date, order_ref: tin?.[1] ?? null },
        cats,
      );
    },
  },
  {
    // Amazon Pay's refund notice. The order number joins it to the Amazon order it refunds.
    id: 'amazonpay-refund',
    domain: 'amazonpay.in',
    subject: /refund/i,
    read: (t, _e, cats) => {
      const m = new RegExp(`refund of (?:₹|Rs\\.?|INR) ?${AMT} for your order:? ([\\d-]{10,})(?:, paid via ([A-Za-z ]+?))? has been (?:successfully )?(?:credited|processed)`, 'i').exec(t);
      if (!m) return null;
      return extraction(
        { kind: 'refund', amount_rupees: rupees(m[1]), merchant: 'Amazon', order_ref: m[2], payment_method: m[3]?.trim() || null, category: null },
        cats,
      );
    },
  },
  // ---------------- HDFC Bank ----------------
  {
    id: 'hdfc-card-spend',
    domain: 'hdfcbank.bank.in',
    read: (t, _e, cats) => {
      const m = new RegExp(
        `Rs\\.? ?${AMT} has been debited from your HDFC Bank Credit Card ending (\\d{4}) towards (.+?) on (\\d{1,2} [A-Za-z]{3},? \\d{4})`,
        'i',
      ).exec(t);
      if (!m) return null;
      return extraction(
        { kind: 'debit', amount_rupees: rupees(m[1]), last4: m[2], merchant: m[3], date: parseDate(m[4]), payment_method: `HDFC credit card ••${m[2]}` },
        cats,
      );
    },
  },
  {
    id: 'hdfc-card-no-otp',
    domain: 'hdfcbank.bank.in',
    read: (t, _e, cats) => {
      const m = new RegExp(`HDFC Bank Card XX(\\d{4}) for Rs\\.? ?${AMT} at (.+?) on (\\d{2}-\\d{2}-\\d{4})`, 'i').exec(t);
      if (!m) return null;
      return extraction(
        { kind: 'debit', amount_rupees: rupees(m[2]), last4: m[1], merchant: m[3], date: parseDate(m[4]), payment_method: `HDFC credit card ••${m[1]}` },
        cats,
      );
    },
  },
  {
    // An autopay (e-mandate) charge. HDFC also sends its card alert ("A charge just happened ... without OTP") for
    // the same charge, from the same address, so this notice is not a second payment: it is skipped.
    id: 'hdfc-card-mandate',
    domain: 'hdfcbank.bank.in',
    read: (t, _e, cats) => {
      const m = new RegExp(
        `Your (.+?) bill, set up through E-mandate.*?paid using your HDFC Bank Credit Card ending (\\d{4}).*?Amount: INR ${AMT} Date: (\\d{2}/\\d{2}/\\d{4})`,
        'i',
      ).exec(t);
      if (!m) return null;
      return extraction(
        {
          kind: 'none', amount_rupees: rupees(m[3]), last4: m[2], merchant: m[1], date: parseDate(m[4]),
          payment_method: `HDFC credit card ••${m[2]} (autopay)`, recurring: true,
        },
        cats,
      );
    },
  },
  {
    // Sent a day or so BEFORE an autopay: nothing has been paid yet. Kept as a renewal reminder (for Subscriptions
    // and the heads-up box), never as a purchase.
    id: 'hdfc-card-mandate-upcoming',
    domain: 'hdfcbank.bank.in',
    read: (t, _e, cats) => {
      const m = new RegExp(
        `upcoming E-?mandate \\(Auto ?payment\\) of INR ${AMT} for (.+?)\\. Amount will be debited from your HDFC Bank Credit Card ending (\\d{4}) on (\\d{2}/\\d{2}/\\d{4})`,
        'i',
      ).exec(t);
      if (!m) return null;
      return extraction(
        {
          kind: 'renewal_reminder', amount_rupees: rupees(m[1]), merchant: m[2], last4: m[3], next_renewal: parseDate(m[4]),
          payment_method: `HDFC credit card ••${m[3]} (autopay)`, recurring: true,
        },
        cats,
      );
    },
  },
  {
    id: 'hdfc-card-refund',
    domain: 'hdfcbank.bank.in',
    read: (t, _e, cats) => {
      const m = new RegExp(
        `reversal of Rs\\.? ?${AMT} has been initiated to your HDFC Bank Credit Card ending (\\d{4}) From Merchant: (.+?) Date Time: (\\d{1,2} [A-Za-z]{3},? \\d{4})`,
        'i',
      ).exec(t);
      if (!m) return null;
      return extraction(
        { kind: 'refund', amount_rupees: rupees(m[1]), last4: m[2], merchant: m[3], date: parseDate(m[4]), payment_method: `HDFC credit card ••${m[2]}` },
        cats,
      );
    },
  },

  // ---------------- Axis Bank ----------------
  {
    id: 'axis-upi',
    domain: 'axis.bank.in',
    subject: /^INR [\d,.]+ was (debited|credited)/i,
    read: (t, _e, cats) => {
      const m = new RegExp(
        `Amount (Debited|Credited): INR ${AMT} Account Number: XX(\\d+) Date & Time: (\\d{2}-\\d{2}-\\d{2,4})[^A-Za-z]*(?:IST)? Transaction Info: (.+?)(?: Feel free| If this| Always open|$)`,
        'i',
      ).exec(t);
      if (!m) return null;
      const debit = m[1].toLowerCase() === 'debited';
      const info = m[5].trim();
      const payee = upiPayee(info);
      const upi = /^UPI\//i.test(info);
      return extraction(
        {
          kind: debit ? 'debit' : 'credit',
          amount_rupees: rupees(m[2]),
          last4: m[3].slice(-4),
          merchant: payee.name,
          to_person: debit && payee.person,
          date: parseDate(m[4]),
          payment_method: `Axis A/c ••${m[3].slice(-4)}${upi ? ' (UPI)' : ''}`,
          category: debit ? undefined : null,
        },
        cats,
      );
    },
  },
  {
    id: 'axis-account-alert',
    domain: 'axis.bank.in',
    read: (t, _e, cats) => {
      const m = new RegExp(
        `A/c no\\. XX(\\d+) has been (debited|credited) with INR ${AMT} on (\\d{2}-\\d{2}-\\d{4})[\\d: ]*(?:IST)? by (.+?)\\. (?:To check|Please|Should)`,
        'i',
      ).exec(t);
      if (!m) return null;
      const debit = m[2].toLowerCase() === 'debited';
      const info = m[5].trim();
      const payee = upiPayee(info);
      const ecs = /^(ECS|NACH|ACH)\b/i.test(info);
      return extraction(
        {
          kind: debit ? 'debit' : 'credit',
          amount_rupees: rupees(m[3]),
          last4: m[1].slice(-4),
          // An ECS/NACH line carries only the mandate's reference, not the biller: leave it for the user.
          merchant: payee.name ?? (ecs || /^\w+\/\w*\d{6,}/.test(info) ? null : info),
          to_person: debit && payee.person,
          date: parseDate(m[4]),
          payment_method: `Axis A/c ••${m[1].slice(-4)}${ecs ? ' (autopay)' : ''}`,
          recurring: ecs,
        },
        cats,
      );
    },
  },

  // ---------------- ICICI Bank ----------------
  {
    id: 'icici-card-spend',
    domain: 'icici.bank.in',
    read: (t, _e, cats) => {
      const m = new RegExp(
        `ICICI Bank Credit Card XX(\\d{4}) has been used for a transaction of INR ${AMT} on ([A-Za-z]{3} \\d{1,2}, \\d{4}).*?Info: (.+?)\\. The Available`,
        'i',
      ).exec(t);
      if (!m) return null;
      return extraction(
        { kind: 'debit', amount_rupees: rupees(m[2]), last4: m[1], merchant: m[4], date: parseDate(m[3]), payment_method: `ICICI credit card ••${m[1]}` },
        cats,
      );
    },
  },
  {
    id: 'icici-card-autopay',
    domain: 'icici.bank.in',
    read: (t, _e, cats) => {
      const m = new RegExp(
        `processed your payment of Rs\\.? ?${AMT} towards (.+?), with Standing Instruction \\S+, on (\\d{1,2} [A-Za-z]+ \\d{4}), through your ICICI Bank Credit Card XX(\\d{4})`,
        'i',
      ).exec(t);
      if (!m) return null;
      return extraction(
        {
          kind: 'debit', amount_rupees: rupees(m[1]), merchant: m[2], date: parseDate(m[3]), last4: m[4],
          payment_method: `ICICI credit card ••${m[4]} (autopay)`, recurring: true,
        },
        cats,
      );
    },
  },
  {
    // Paying the card's bill moves money between your own accounts: not spending.
    id: 'icici-card-bill-paid',
    domain: 'icici.bank.in',
    read: (t, _e, cats) => {
      const m = new RegExp(`received payment of INR ${AMT} on your ICICI Bank Credit Card account [\\dX ]*?(\\d{4}) on (\\d{1,2}-[A-Za-z]{3}-\\d{4})`, 'i').exec(t);
      if (!m) return null;
      return extraction(
        { kind: 'transfer', amount_rupees: rupees(m[1]), last4: m[2], merchant: `ICICI card ••${m[2]} bill`, date: parseDate(m[3]), payment_method: null, category: null },
        cats,
      );
    },
  },

  // ---------------- SBI ----------------
  {
    id: 'sbi-account',
    domain: 'sbi.bank.in',
    read: (t, _e, cats) => {
      const m = new RegExp(`A/C X*(\\d+) has a (debit|credit) by ([A-Za-z ]+?) of Rs\\.? ?${AMT} on (\\d{2}/\\d{2}/\\d{2,4})`, 'i').exec(t);
      if (!m) return null;
      const debit = m[2].toLowerCase() === 'debit';
      // SBI's alert never names the other side, so the payee is left for the user to fill in.
      return extraction(
        {
          kind: debit ? 'debit' : 'credit', amount_rupees: rupees(m[4]), last4: m[1].slice(-4), merchant: null,
          date: parseDate(m[5]), payment_method: `SBI A/c ••${m[1].slice(-4)}`, category: debit ? undefined : null,
        },
        cats,
      );
    },
  },

  // ---------------- CRED ----------------
  {
    id: 'cred-card-bill-paid',
    domain: 'cred.club',
    read: (t, _e, cats) => {
      const m = new RegExp(`credit card payment was successful.*?((?:[A-Z][A-Za-z]* )?[A-Z][A-Za-z]* Bank) [•.]+ ?(\\d{4}).*?amount paid ₹ ?${AMT} payment date ([A-Za-z]{3} \\d{1,2}, \\d{4})`).exec(t);
      if (!m) return null;
      const order = /Order ID: (\w+)/i.exec(t);
      return extraction(
        {
          kind: 'transfer', amount_rupees: rupees(m[3]), last4: m[2], merchant: `${m[1]} card ••${m[2]} bill`,
          date: parseDate(m[4]), payment_method: 'CRED', order_ref: order?.[1] ?? null, category: null,
        },
        cats,
      );
    },
  },

  // ---------------- Receipts ----------------
  {
    id: 'zomato-order',
    domain: 'zomato.com',
    subject: /^Your Zomato order from /i,
    read: (t, _e, cats) => {
      const m = new RegExp(`Total paid - ₹ ?${AMT}`, 'i').exec(t);
      if (!m) return null;
      const order = /ORDER ID: ?(\d+)/i.exec(t);
      return extraction({ kind: 'receipt', amount_rupees: rupees(m[1]), merchant: 'Zomato', order_ref: order?.[1] ?? null }, cats);
    },
  },
  {
    id: 'swiggy-order',
    domain: 'swiggy.in',
    subject: /order was (successfully )?delivered/i,
    read: (t, _e, cats) => {
      const m = new RegExp(`Paid Via ([A-Za-z ]+?) ₹ ?${AMT}`, 'i').exec(t);
      if (!m) return null;
      const order = /Order ID: ?(\d+)/i.exec(t);
      return extraction(
        { kind: 'receipt', amount_rupees: rupees(m[2]), merchant: 'Swiggy', order_ref: order?.[1] ?? null, payment_method: m[1].trim() },
        cats,
      );
    },
  },
  {
    id: 'uber-trip',
    domain: 'uber.com',
    subject: /trip with Uber/i,
    read: (t, _e, cats) => {
      const m = new RegExp(`\\bTotal ₹ ?${AMT}`, 'i').exec(t);
      if (!m) return null;
      const pay = /Payments (.+?) ₹/i.exec(t);
      return extraction(
        { kind: 'receipt', amount_rupees: rupees(m[1]), merchant: 'Uber', date: parseDate(t.slice(0, 40)), payment_method: pay?.[1].trim() ?? null },
        cats,
      );
    },
  },
  {
    // Apple confirms a new subscription and then sends the receipt for the charge: only the receipt counts.
    id: 'apple-subscription-confirmed',
    domain: 'email.apple.com',
    subject: /^Your Subscription is Confirmed/i,
    read: (_t, _e, cats) => extraction({ kind: 'none', amount_rupees: null }, cats),
  },
  {
    id: 'apple-receipt',
    domain: 'email.apple.com',
    subject: /^Your receipt from Apple/i,
    read: (t, _e, cats) => {
      const item = /Apple Account: \S+ (.+?) SAC:/i.exec(t);
      const pay = new RegExp(`((?:Visa|Mastercard|RuPay|Amex|American Express|UPI)[^₹]*?) ₹ ?${AMT}`, 'i').exec(t);
      if (!item || !pay) return null;
      const order = /Order ID: (\w+)/i.exec(t);
      const renews = /Renews (\d{1,2} [A-Za-z]+ \d{4})/i.exec(t);
      const name = item[1].replace(/\((?:Monthly|Yearly|Annual|Weekly)\)/i, '').trim().slice(0, 80);
      const monthly = /\(Monthly\)/i.test(item[1]);
      const yearly = /\((?:Yearly|Annual)\)/i.test(item[1]);
      return extraction(
        {
          kind: 'receipt', amount_rupees: rupees(pay[2]), merchant: name, date: parseDate(t.slice(0, 60)),
          order_ref: order?.[1] ?? null, payment_method: pay[1].replace(/•+/g, '••').trim(),
          recurring: monthly || yearly, cycle: monthly ? 'monthly' : yearly ? 'yearly' : 'none',
          next_renewal: renews ? parseDate(renews[1]) : null, category: defaultCategory('apple', cats),
        },
        cats,
      );
    },
  },
];

/**
 * The fixed-pattern reading of an email, or null when no reader matches (the AI reads it instead).
 * `body` is the cleaned body the AI would get; `categoryNames` are the user's categories.
 */
export function parseEmail(email: RawEmail, body: string, categoryNames: string[]): Parsed | null {
  if (email.from === 'SMS') return null;
  const t = flatten(body);
  for (const rule of RULES) {
    if (!fromDomain(email.from, rule.domain)) continue;
    if (rule.subject && !rule.subject.test(email.subject.trim())) continue;
    const x = rule.read(t, email, categoryNames);
    if (!x || (x.kind !== 'none' && !(x.amount_rupees! > 0))) continue;
    return { parser: rule.id, x };
  }
  return null;
}

/** The parser ids, for the sync log and tests. */
export const PARSER_IDS = RULES.map((r) => r.id);
