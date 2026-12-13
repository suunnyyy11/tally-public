const SENDER_DOMAINS = [
  // Indian banks moved their alerts to .bank.in addresses (alerts@axis.bank.in, alerts@hdfcbank.bank.in).
  'bank.in', 'hdfcbank.net', 'icicibank.com', 'axisbank.com', 'sbi.co.in', 'kotak.com',
  'idfcfirstbank.com', 'yesbank.in', 'federalbank.co.in', 'paytm.com', 'phonepe.com',
  'amazonpay.in', 'swiggy.in', 'zomato.com', 'zeptonow.com', 'blinkit.com',
  'bigbasket.com', 'flipkart.com', 'amazon.in', 'myntra.com', 'uber.com',
  'olacabs.com', 'rapido.bike', 'netflix.com', 'spotify.com', 'apple.com',
  'google.com', 'hotstar.com', 'irctc.co.in', 'makemytrip.com', 'redbus.in', 'goibibo.com', 'cleartrip.com',
  'ixigo.com', 'bookmyshow.com',
];

const SUBJECT_WORDS = [
  'debited', 'credited', 'spent', 'receipt', 'invoice', 'order', 'payment', 'refund',
  'cashback', 'subscription', 'renew', 'renewal', 'trial',
];

/** Gmail search query for money emails received after `afterDate` (YYYY-MM-DD), outside the Promotions and Social tabs. */
export function gmailQuery(afterDate: string): string {
  const after = afterDate.replaceAll('-', '/');
  const from = SENDER_DOMAINS.map((d) => `from:${d}`).join(' ');
  // Gmail's Promotions and Social tabs hold offers and newsletters, not receipts or bank alerts: skipping them
  // keeps the AI from reading (and paying for) ads from the shops above.
  return `after:${after} ({${from}} OR subject:(${SUBJECT_WORDS.join(' OR ')})) -category:promotions -category:social`;
}
