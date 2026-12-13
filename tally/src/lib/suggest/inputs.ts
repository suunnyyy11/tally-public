import type { SupabaseClient } from "@supabase/supabase-js";
import { toTx, TX_COLUMNS } from "../data/transactions";
import { addDays } from "../money/dates";
import { usualCategoryByDay } from "../money/usual";
import type { Budget, Category, Tx } from "../money/types";
import type { SubRow, SuggestionInput } from "./rules";

/**
 * The one place that gathers what buildSuggestions needs. The daily job (service role) and Home
 * (the user's RLS client) both call it, so a card on Home is always one the job would also send.
 * Every query filters by user_id explicitly, so it is correct with either client.
 */

const PAGE = 1000;
export const TX_HISTORY_DAYS = 400; // a bit over 13 months
const PRICE_RISE_FRESH_DAYS = 35; // a price rise is news only while the new price was charged this recently

/** Reads every row of a query, page by page (PostgREST caps one response at 1000 rows). */
export async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

export type TxHistory = { txs: Tx[]; firstDate: string | null };

/** The last 400 days of transactions (oldest first) and the date of the user's very first one. */
export async function loadTxHistory(sb: SupabaseClient, userId: string, today: string): Promise<TxHistory> {
  const txs = (
    await fetchAll<unknown>((from, to) =>
      sb.from("transactions").select(TX_COLUMNS).eq("user_id", userId).gte("occurred_on", addDays(today, -TX_HISTORY_DAYS)).lte("occurred_on", today)
        .order("occurred_on", { ascending: true }).order("id").range(from, to),
    )
  ).map(toTx);
  const { data: first, error } = await sb.from("transactions").select("occurred_on").eq("user_id", userId)
    .order("occurred_on", { ascending: true }).limit(1).maybeSingle();
  if (error) throw error;
  return { txs, firstDate: first?.occurred_on ?? null };
}

/** Live subscriptions in suggestion shape: dismissed dropped; a price rise only when fresh and not typed by the user. */
export async function loadSubs(sb: SupabaseClient, userId: string, today: string): Promise<SubRow[]> {
  const { data, error } = await sb
    .from("subscriptions")
    .select("id, merchant_key, name, amount_paise, cycle, next_renewal, last_charged_on, previous_amount_paise, trial_ends_on, status, amount_set_by_user")
    .eq("user_id", userId)
    .neq("status", "dismissed")
    .order("name");
  if (error) throw error;
  const freshFrom = addDays(today, -PRICE_RISE_FRESH_DAYS);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((r: any): SubRow => {
    const fresh = r.last_charged_on !== null && r.last_charged_on >= freshFrom;
    const previous = fresh && !r.amount_set_by_user && r.previous_amount_paise !== null ? Number(r.previous_amount_paise) : null;
    return {
      id: r.id,
      merchantKey: r.merchant_key,
      name: r.name,
      amountPaise: Number(r.amount_paise),
      cycle: r.cycle,
      nextRenewal: r.next_renewal,
      lastChargedOn: r.last_charged_on,
      previousAmountPaise: previous,
      trialEndsOn: r.trial_ends_on,
      status: r.status,
    };
  });
}

/**
 * Everything buildSuggestions needs, plus the user's first transaction date.
 * Pass `history` when the caller already loaded it (the daily job needs it earlier) and `subs`
 * when subscriptions were just rewritten (they are read here, after detection, by default).
 */
export async function loadSuggestionInputs(
  sb: SupabaseClient,
  userId: string,
  today: string,
  opts: { history?: TxHistory } = {},
): Promise<SuggestionInput & { firstDate: string | null }> {
  const [history, catRes, budRes, subs] = await Promise.all([
    opts.history ?? loadTxHistory(sb, userId, today),
    sb.from("categories").select("id, name, kind, sort, is_system").eq("user_id", userId),
    sb.from("budgets").select("category_id, monthly_paise").eq("user_id", userId),
    loadSubs(sb, userId, today),
  ]);
  if (catRes.error) throw catRes.error;
  if (budRes.error) throw budRes.error;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const categories: Category[] = (catRes.data ?? []).map((r: any) => ({ id: r.id, name: r.name, kind: r.kind, sort: r.sort, isSystem: r.is_system }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const budgets: Budget[] = (budRes.data ?? []).map((r: any) => ({ categoryId: r.category_id, monthlyPaise: Number(r.monthly_paise) }));
  return {
    today,
    txs: history.txs,
    subs,
    budgets,
    categories,
    usualByCatToday: usualCategoryByDay(history.txs, today, Number(today.slice(8, 10)), history.firstDate),
    firstDate: history.firstDate,
  };
}

/** Fallback when loading fails: nothing to suggest, so callers can still render. */
export function emptySuggestionInputs(today: string): SuggestionInput & { firstDate: string | null } {
  return { today, txs: [], subs: [], budgets: [], categories: [], usualByCatToday: null, firstDate: null };
}
