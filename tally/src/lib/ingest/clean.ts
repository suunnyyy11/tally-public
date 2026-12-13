import type { RawEmail } from './types';

const NAMED: Record<string, string> = {
  amp: '&', nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '\u2019', lsquo: '\u2018',
  rdquo: '\u201d', ldquo: '\u201c', ndash: '\u2013', mdash: '\u2014', hellip: '\u2026',
};

function decodeEntity(whole: string, e: string): string {
  let code: number | undefined;
  if (e[0] === '#') code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  else return NAMED[e.toLowerCase()] ?? whole;
  if (code === undefined || !Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
  if (code === 0) return ''; // Postgres text cannot hold NUL
  if (code >= 0xd800 && code <= 0xdfff) return '\uFFFD'; // a lone surrogate is not valid UTF-8
  return code === 160 ? ' ' : String.fromCodePoint(code);
}

export function htmlToText(html: string): string {
  const s = html
    .replace(/<(style|script)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(td|th)\b[^>]*>/gi, ' ')
    .replace(/<\/?(p|div|tr|li|h[1-6]|table|ul|ol|section|header|footer)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => decodeEntity(m, e));
  return s
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter((l) => l.length > 0)
    .join('\n');
}

const FOOTER = /unsubscribe|this is a system.generated|do not reply|privacy policy/i;

export function cleanBody(email: RawEmail): string {
  const fromHtml = email.html ? htmlToText(email.html) : '';
  // Some senders (Amazon Pay) put only a placeholder such as "Default email text body" in the plain part and the
  // real message in the HTML: a plain part far shorter than the HTML's text is not the message.
  const plain = email.text.trim();
  const raw = plain && !(plain.length < 80 && fromHtml.length > plain.length * 2) ? email.text : fromHtml;
  // Plain-text bank alerts pad every line with dozens of spaces and add blank lines by the hundred: squeeze them, or
  // the payee line falls past the cap (and the stored excerpt is all spaces).
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter((l) => l.length > 0);
  // Cut where the footer starts, not at the start of its line: some banks (SBI, HDFC) write the whole alert on
  // one line that ends in "Please do not reply", and dropping that line dropped the payment with it.
  // A short footer line goes whole; a long one keeps what comes before the footer words.
  // A notice at the very top ("This is a system generated mail. Please do not reply", as IRCTC opens every ticket)
  // is not the footer: a footer line counts only once most of the message lies above it, or little follows it.
  // The first line is never a footer unless it is the only line (a one-line alert that ends in its footer words).
  const total = lines.reduce((n, l) => n + l.length + 1, 0);
  let seen = 0;
  const cut = lines.findIndex((l, i) => {
    const before = seen;
    seen += l.length + 1;
    if (!FOOTER.test(l)) return false;
    if (i === 0) return lines.length === 1;
    return before >= total * 0.25 || total - seen < 200;
  });
  let kept = lines;
  if (cut !== -1) {
    const line = lines[cut];
    const head = line.length > 160 ? line.slice(0, line.search(FOOTER)).trim() : '';
    kept = [...lines.slice(0, cut), ...(head ? [head] : [])];
  }
  return sliceCodePoints(sanitizeText(kept.join('\n').trim()), 4000);
}

/** At most 300 characters (code points, as Postgres char_length counts them); never splits an emoji. */
export function excerpt(body: string): string {
  return sliceCodePoints(sanitizeText(body), 300);
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Text safe to store in Postgres: NUL removed (text and jsonb reject it, 22P05) and lone UTF-16 surrogates
 * replaced with U+FFFD (not encodable as UTF-8). Applied to every email/SMS field before it is written.
 */
export function sanitizeText(s: string): string {
  return s.replace(/\u0000/g, '').replace(LONE_SURROGATE, '\uFFFD');
}

/** The email with every text field made safe to store (see sanitizeText). */
export function sanitizeEmail(email: RawEmail): RawEmail {
  return {
    ...email,
    from: sanitizeText(email.from),
    subject: sanitizeText(email.subject),
    text: sanitizeText(email.text),
    html: email.html === null ? null : sanitizeText(email.html),
  };
}

/** The first `n` code points of `s`. */
export function sliceCodePoints(s: string, n: number): string {
  if (s.length <= n) return s;
  let out = '';
  let count = 0;
  for (const ch of s) {
    if (count === n) break;
    out += ch;
    count++;
  }
  return out;
}
