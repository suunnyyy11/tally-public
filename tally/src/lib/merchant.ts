/** Normalise a merchant name to a stable key. Smarter matching is Stage 2's job. */
export function merchantKey(name: string): string {
  return name
    .toLowerCase()
    .split("*")[0]
    .split(" - ")[0]
    .replace(/[^a-z0-9]/g, "");
}

/** Keys match when equal, or one is a prefix of the other with length >= 4. */
export function merchantKeysMatch(a: string, b: string): boolean {
  if (a === '' || b === '') return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.startsWith(short);
}

// Short all-caps names kept as acronyms when a multi-word ALL CAPS name is title-cased.
const ACRONYMS = new Set(['HDFC', 'SBI', 'ICICI', 'IRCTC', 'BESCOM', 'LIC', 'UPI', 'NEFT', 'IMPS', 'RTGS', 'IDFC', 'AU', 'RBL', 'BSNL', 'MTNL', 'KSEB', 'TNEB', 'MSEDCL', 'BPCL', 'HPCL', 'IOCL', 'IKEA', 'KFC', 'BMTC', 'BEST', 'GST', 'EMI', 'ATM', 'IGL', 'MGL']);

const ALIASES: Record<string, string> = {
  disneyhotstar: 'Hotstar',
  jiohotstar: 'Hotstar',
  hotstar: 'Hotstar',
  bundltechnologies: 'Swiggy',
  zomato: 'Zomato',
  amazonpay: 'Amazon',
  amazonsellerservices: 'Amazon',
  one97communications: 'Paytm',
};

const DOMAIN_SUFFIX = /\.(?:co\.in|com|in)$/i;
const COMPANY_SUFFIX = /[\s,]+(?:pvt\.?\s*ltd|private\s+limited|ltd|limited|llp|inc)[.\s]*$/i;
const PRODUCT_WORD = /\s+(?:prepaid\s+recharge|prepaid|postpaid|recharge)$/i;

/** Cleans an extracted merchant name for display and matching. Pure; never returns an empty string for a non-empty input. */
export function tidyMerchant(name: string | null): string | null {
  if (name === null) return null;
  const original = name.trim().replace(/\s+/g, ' ');
  if (original.includes('@')) return name.trim(); // a UPI address stays as it is
  let s = original;
  for (let prev = ''; prev !== s; ) {
    prev = s;
    s = s.replace(DOMAIN_SUFFIX, '').replace(COMPANY_SUFFIX, '').replace(PRODUCT_WORD, '').trim();
  }
  if (s === '') return original;
  const alias = ALIASES[merchantKey(s)];
  if (alias) return alias;
  // Only multi-word ALL CAPS names are shouting ("ACME TECHNOLOGIES"); a single all-caps word is usually an
  // acronym (IRCTC, HDFC, OLA) and stays. Known acronyms keep their caps inside a longer name.
  const words = s.split(/\s+/);
  if (words.length > 1 && /[A-Z]/.test(s) && s === s.toUpperCase()) {
    s = words
      .map((w) => (ACRONYMS.has(w.replace(/[^A-Z0-9]/g, '')) ? w : w.charAt(0) + w.slice(1).toLowerCase()))
      .join(' ');
  }
  return s;
}
