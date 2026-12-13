export const MAX_PAISE = 1_000_000 * 100; // Rs 10,00,000

const rupees = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

export function formatINR(paise: number): string {
  const abs = Math.abs(Math.round(paise));
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const sign = paise < 0 && abs > 0 ? '-' : '';
  const base = `${sign}₹${rupees.format(whole)}`;
  return frac === 0 ? base : `${base}.${String(frac).padStart(2, '0')}`;
}

export function parseAmountToPaise(input: string): { ok: true; paise: number } | { ok: false; error: string } {
  const cleaned = input.replace(/[₹,\s]/g, '');
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!m) return { ok: false, error: 'Enter a valid amount, like 250 or 49.50' };
  const paise = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
  if (paise <= 0) return { ok: false, error: 'Amount must be more than zero' };
  if (paise > MAX_PAISE) return { ok: false, error: 'Amount is too large (max ₹10,00,000)' };
  return { ok: true, paise };
}
