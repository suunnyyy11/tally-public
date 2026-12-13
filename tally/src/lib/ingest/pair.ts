import type { SupabaseClient } from '@supabase/supabase-js';

/** A spend or income row that could be one half of a move between the user's own accounts. */
export type PairCandidate = {
  id: string;
  kind: 'spend' | 'income';
  date: string;
  amountPaise: number;
  /** Sender domains of the alerts behind it ('sms' for a text message, which names no bank). */
  senders: string[];
};

/** Money leaving one account and arriving in another is usually seen the same day, at most a day apart. */
export const PAIR_DAYS = 1;

function daysApart(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
}

/** Two alerts from the same bank address are the same account, so not a move between accounts. */
function differentAccounts(a: string[], b: string[]): boolean {
  const known = (s: string[]) => s.filter((d) => d !== 'sms');
  const ka = known(a);
  const kb = new Set(known(b));
  return !ka.some((d) => kb.has(d));
}

/**
 * Pairs each outgoing amount with the same amount arriving in a different account within a day. A pair is
 * made only when it is the only match on both sides: two possible partners means Tally cannot tell, so it
 * leaves both alone. Returns [outId, inId] pairs.
 */
export function findTransferPairs(rows: PairCandidate[]): Array<[string, string]> {
  const outs = rows.filter((r) => r.kind === 'spend');
  const ins = rows.filter((r) => r.kind === 'income');
  const fits = (o: PairCandidate, i: PairCandidate) =>
    o.amountPaise === i.amountPaise && daysApart(o.date, i.date) <= PAIR_DAYS && differentAccounts(o.senders, i.senders);
  const pairs: Array<[string, string]> = [];
  for (const o of outs) {
    const matches = ins.filter((i) => fits(o, i));
    if (matches.length !== 1) continue;
    const i = matches[0];
    if (outs.filter((x) => fits(x, i)).length !== 1) continue;
    pairs.push([o.id, i.id]);
  }
  return pairs;
}

/** "alerts@axis.bank.in", "Axis <alerts@axis.bank.in>" -> "axis.bank.in"; "SMS" -> "sms". */
export function senderDomain(sender: string | null): string | null {
  if (!sender) return null;
  if (sender.trim().toUpperCase() === 'SMS') return 'sms';
  const m = sender.match(/@([^>\s]+)/);
  return m ? m[1].toLowerCase() : null;
}

/** Spend categories a move between accounts lands in: a person, or nothing in particular. */
const PAIRABLE_SPEND = new Set(['people', 'other']);

/**
 * Service role. Finds untouched spends (to a person, "Other", or an unknown payee) and incomes from `from`
 * onwards and turns each matched pair into two transfers that count as neither spending nor income.
 * Rows the user said are not transfers (no_pair) are never touched. Returns how many pairs were made.
 */
export async function pairTransfers(admin: SupabaseClient, userId: string, from: string): Promise<number> {
  const cats = await admin.from('categories').select('id, name, kind').eq('user_id', userId);
  if (cats.error) throw cats.error;
  const pairableSpend = new Set(
    (cats.data ?? []).filter((c) => c.kind === 'spend' && PAIRABLE_SPEND.has(String(c.name).toLowerCase())).map((c) => c.id as string),
  );
  const { data, error } = await admin
    .from('transactions')
    .select('id, kind, occurred_on, amount_paise, counted_paise, merchant, category_id, transaction_emails(processed_emails(sender))')
    .eq('user_id', userId)
    .eq('status', 'active')
    .eq('no_pair', false)
    .is('transfer_side', null)
    .in('kind', ['spend', 'income'])
    .gte('occurred_on', from);
  if (error) throw error;
  const rows: PairCandidate[] = [];
  for (const r of data ?? []) {
    if (Number(r.counted_paise) !== Number(r.amount_paise)) continue; // partly refunded or cashback'd: a purchase
    const blank = !r.merchant || String(r.merchant).trim().toLowerCase() === 'unknown';
    if (r.kind === 'spend' && !blank && !pairableSpend.has(r.category_id)) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const links = (r.transaction_emails ?? []) as any[];
    const senders = links.map((l) => senderDomain(l.processed_emails?.sender ?? null)).filter((s): s is string => s !== null);
    if (senders.length === 0) continue; // typed in by hand: the user knows what it is
    rows.push({ id: r.id, kind: r.kind, date: r.occurred_on, amountPaise: Number(r.amount_paise), senders });
  }
  let made = 0;
  for (const [outId, inId] of findTransferPairs(rows)) {
    const o = await admin
      .from('transactions')
      .update({ kind: 'transfer', counted_paise: 0, transfer_side: 'out', transfer_pair: inId, needs_check: false })
      .eq('id', outId)
      .eq('kind', 'spend')
      .is('transfer_side', null)
      .select('id');
    if (o.error) throw o.error;
    if (!o.data?.length) continue;
    const i = await admin
      .from('transactions')
      .update({ kind: 'transfer', counted_paise: 0, transfer_side: 'in', transfer_pair: outId, needs_check: false })
      .eq('id', inId)
      .eq('kind', 'income')
      .is('transfer_side', null)
      .select('id');
    if (i.error) throw i.error;
    if (!i.data?.length) {
      // The income changed meanwhile: put the spend back as it was.
      const back = await admin
        .from('transactions')
        .update({ kind: 'spend', counted_paise: Number(rows.find((r) => r.id === outId)!.amountPaise), transfer_side: null, transfer_pair: null })
        .eq('id', outId);
      if (back.error) throw back.error;
      continue;
    }
    made++;
  }
  return made;
}
