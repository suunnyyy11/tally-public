import type { SupabaseClient } from "@supabase/supabase-js";
import { parseAmountToPaise } from "../money/format";
import { todayIST } from "../money/dates";
import { merchantKey } from "../merchant";
import type { Tx } from "../money/types";
import type { ReportRow } from "../money/report";

export const TX_COLUMNS =
  "id, occurred_on, amount_paise, counted_paise, kind, status, merchant, category_id, source, needs_check, note, refund_of, order_ref, transfer_side, check_reason, payment_method, has_alert, has_receipt";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toTx(r: any): Tx {
  return {
    id: r.id,
    date: r.occurred_on,
    amountPaise: Number(r.amount_paise),
    countedPaise: Number(r.counted_paise ?? 0),
    kind: r.kind,
    status: r.status,
    merchant: r.merchant ?? "",
    categoryId: r.category_id,
    source: r.source,
    needsCheck: r.needs_check,
    note: r.note,
    refundOf: r.refund_of ?? null,
    orderRef: r.order_ref ?? null,
    transferSide: r.transfer_side ?? null,
    checkReason: r.check_reason ?? null,
    paymentMethod: r.payment_method ?? null,
    hasAlert: r.has_alert ?? true,
    hasReceipt: r.has_receipt ?? false,
  };
}

export async function listTransactions(sb: SupabaseClient, fromDate: string, toDate: string): Promise<Tx[]> {
  const { data, error } = await sb
    .from("transactions")
    .select(`${TX_COLUMNS}, transaction_emails(processed_emails(sender))`)
    .gte("occurred_on", fromDate)
    .lte("occurred_on", toDate)
    .order("occurred_on", { ascending: false })
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((r) => ({ ...toTx(r), via: viaOf(r) }));
}

/** The month's rows for the report, each with the Gmail message it was read from (the first email, not an SMS). */
export async function listReportRows(sb: SupabaseClient, fromDate: string, toDate: string): Promise<ReportRow[]> {
  const { data, error } = await sb
    .from("transactions")
    .select(`${TX_COLUMNS}, transaction_emails(processed_emails(gmail_id, sender))`)
    .gte("occurred_on", fromDate)
    .lte("occurred_on", toDate)
    .order("occurred_on", { ascending: false })
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((r) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mails = (r.transaction_emails ?? []).map((l: any) => (Array.isArray(l.processed_emails) ? l.processed_emails[0] : l.processed_emails));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mail = mails.find((m: any) => m && m.sender !== "SMS" && m.gmail_id && !String(m.gmail_id).startsWith("sms:"));
    return { ...toTx(r), via: viaOf(r), gmailId: mail?.gmail_id ?? null };
  });
}

/** "sms" when the row has linked messages and all of them are SMS; "email" otherwise; null for quick adds. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function viaOf(r: any): "email" | "sms" | null {
  if (r.source === "quick") return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const senders: (string | null)[] = (r.transaction_emails ?? []).map((l: any) => {
    const pe = Array.isArray(l.processed_emails) ? l.processed_emails[0] : l.processed_emails;
    return pe?.sender ?? null;
  });
  return senders.length > 0 && senders.every((s) => s === "SMS") ? "sms" : "email";
}

/** Date of the user's first-ever transaction (RLS-scoped), or null when there are none. */
export async function firstTransactionDate(sb: SupabaseClient): Promise<string | null> {
  const { data, error } = await sb
    .from("transactions")
    .select("occurred_on")
    .order("occurred_on", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.occurred_on ?? null;
}

/** One transaction by id (RLS-scoped), or null when it does not exist or is not yours. */
export async function getTransaction(sb: SupabaseClient, id: string): Promise<Tx | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const { data, error } = await sb.from("transactions").select(TX_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw error;
  return data ? toTx(data) : null;
}

export async function lastUsedCategoryIds(sb: SupabaseClient, limit: number): Promise<string[]> {
  const { data, error } = await sb
    .from("transactions")
    .select("category_id")
    .not("category_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw error;
  const seen = new Set<string>();
  for (const r of data ?? []) {
    seen.add(r.category_id);
    if (seen.size >= limit) break;
  }
  return [...seen];
}

export async function addQuickTransaction(
  sb: SupabaseClient,
  input: { amount: string; categoryId: string; note?: string; now?: Date },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const parsed = parseAmountToPaise(input.amount);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const { data: userData } = await sb.auth.getUser();
  const userId = userData.user?.id;
  if (!userId) return { ok: false, error: "You are signed out. Sign in again." };

  const { data: cat } = await sb.from("categories").select("name, kind").eq("id", input.categoryId).maybeSingle();
  if (!cat) return { ok: false, error: "Pick a category" };

  const note = input.note?.trim() || null;
  const merchant = note ?? cat.name;
  const { data, error } = await sb
    .from("transactions")
    .insert({
      user_id: userId,
      occurred_on: todayIST(input.now),
      amount_paise: parsed.paise,
      counted_paise: parsed.paise,
      kind: cat.kind === "income" ? "income" : "spend",
      merchant,
      merchant_key: merchantKey(merchant),
      category_id: input.categoryId,
      source: "quick",
      note,
    })
    .select("id")
    .single();
  if (error || !data) return { ok: false, error: "Could not save. Try again." };
  return { ok: true, id: data.id };
}

/** Deletes one row (RLS-scoped). Returns false if nothing was deleted. Pass source to restrict the delete. */
export async function deleteTransaction(
  sb: SupabaseClient,
  id: string,
  source?: "quick" | "email",
): Promise<boolean> {
  let q = sb.from("transactions").delete().eq("id", id);
  if (source) q = q.eq("source", source);
  const { data, error } = await q.select("id");
  if (error) throw error;
  return (data ?? []).length > 0;
}

export type TxEdit = { merchant: string; amount: string; date: string };

/**
 * Corrects an entry's shop name, amount and date (RLS-scoped). The amount that counts moves with the amount: a
 * partly refunded purchase keeps its refund taken off; transfers and cash out still count nothing. Editing also
 * clears Tally's "not sure" flag, since the user has now checked it. Throws a plain-words Error on bad input.
 */
export async function editTransaction(sb: SupabaseClient, id: string, edit: TxEdit, now: Date = new Date()): Promise<void> {
  const merchant = edit.merchant.trim().replace(/\s+/g, " ");
  if (!merchant) throw new Error("Give it a shop or person name.");
  if (merchant.length > 80) throw new Error("Keep the name under 80 characters.");
  const amount = parseAmountToPaise(edit.amount);
  if (!amount.ok) throw new Error(amount.error);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(edit.date) || Number.isNaN(Date.parse(`${edit.date}T00:00:00Z`))) throw new Error("Pick a date.");
  if (edit.date > todayIST(now)) throw new Error("The date can't be in the future.");
  if (edit.date < "2000-01-01") throw new Error("Pick a date after 2000.");

  const { data: tx, error: e1 } = await sb
    .from("transactions")
    .select("amount_paise, counted_paise, kind, status")
    .eq("id", id)
    .maybeSingle();
  if (e1) throw e1;
  if (!tx) throw new Error("That entry is gone.");
  const oldAmount = Number(tx.amount_paise);
  const oldCounted = Number(tx.counted_paise ?? 0);
  let counted = oldCounted;
  if (tx.kind === "spend" && tx.status === "active") counted = Math.max(0, amount.paise - (oldAmount - oldCounted));
  else if (tx.kind === "income") counted = amount.paise;

  const { error: e2 } = await sb
    .from("transactions")
    .update({
      merchant,
      merchant_key: merchantKey(merchant),
      amount_paise: amount.paise,
      counted_paise: counted,
      occurred_on: edit.date,
      needs_check: false,
      check_reason: null,
    })
    .eq("id", id);
  if (e2) throw new Error("Could not save that.");
}

/** Corrects a transaction's category and teaches the merchant rule so future spends from it land there too. */
export async function setTransactionCategory(sb: SupabaseClient, txId: string, categoryId: string): Promise<void> {
  const { data: userData } = await sb.auth.getUser();
  const userId = userData.user?.id;
  if (!userId) throw new Error("You are signed out. Sign in again.");
  const { data: tx, error: e1 } = await sb
    .from("transactions")
    .select("merchant_key, kind")
    .eq("id", txId)
    .maybeSingle();
  if (e1) throw e1;
  if (!tx) throw new Error("Transaction not found");
  const { data: cat } = await sb.from("categories").select("kind").eq("id", categoryId).maybeSingle();
  if (!cat) throw new Error("That category is not available");
  if ((tx.kind === "income" || tx.kind === "spend") && cat.kind !== tx.kind) {
    throw new Error("That category does not fit this transaction");
  }
  const { error: e2 } = await sb
    .from("transactions")
    .update({ category_id: categoryId, needs_check: false })
    .eq("id", txId);
  if (e2) throw new Error("That category is not available");
  if (tx.merchant_key) {
    const { error: e3 } = await sb
      .from("merchant_rules")
      .upsert({ user_id: userId, merchant_key: tx.merchant_key, category_id: categoryId });
    if (e3) throw new Error("Could not save the merchant rule");
  }
}

export type TxEmail = { sender: string; subject: string; date: string; excerpt: string };

/** Emails (or SMS texts, sender "SMS") that a transaction was read from. RLS-scoped, so another user's id gives []. */
export async function getTransactionEmails(sb: SupabaseClient, txId: string): Promise<TxEmail[]> {
  const { data, error } = await sb
    .from("transaction_emails")
    .select("processed_emails(sender, subject, received_on, excerpt)")
    .eq("transaction_id", txId);
  if (error) throw error;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = (data ?? []) as any[];
  return rows
    .map((r) => (Array.isArray(r.processed_emails) ? r.processed_emails[0] : r.processed_emails))
    .filter(Boolean)
    .map((e) => ({
      sender: e.sender ?? "",
      subject: e.subject ?? "",
      date: e.received_on ?? "",
      excerpt: e.excerpt ?? "",
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Refund rows that point at an original purchase. */
export async function getRefundRows(sb: SupabaseClient, originalId: string): Promise<Tx[]> {
  const { data, error } = await sb
    .from("transactions")
    .select(TX_COLUMNS)
    .eq("refund_of", originalId)
    .order("occurred_on", { ascending: true });
  if (error) throw error;
  return (data ?? []).map(toTx);
}

function isBlankName(m: string | null): boolean {
  const t = (m ?? "").trim().toLowerCase();
  return t === "" || t === "unknown";
}

/**
 * "Just a transfer": a spend, an income, or an unmatched standalone refund stops counting. Everything else is
 * rejected. With `always`, the payee or payer is remembered as one of the user's own accounts: its other
 * spends and incomes become transfers now, and future ones are saved as transfers. Returns how many other
 * rows changed.
 */
export async function markTransfer(sb: SupabaseClient, txId: string, always = false): Promise<number> {
  const reject = () => new Error("Only spends and money in can be marked as a transfer.");
  const { data: tx, error } = await sb
    .from("transactions")
    .select("kind, refund_of, merchant, merchant_key, user_id")
    .eq("id", txId)
    .maybeSingle();
  if (error) throw error;
  if (!tx) throw new Error("Transaction not found");
  const ok = tx.kind === "spend" || tx.kind === "income" || (tx.kind === "refund" && !tx.refund_of);
  if (!ok) throw reject();
  const side = tx.kind === "income" ? "in" : "out";
  // Guard in the update too, so a race cannot convert a row that changed kind meanwhile.
  let q = sb
    .from("transactions")
    .update({ kind: "transfer", counted_paise: 0, needs_check: false, transfer_side: side })
    .eq("id", txId);
  q = tx.kind === "refund" ? q.eq("kind", "refund").is("refund_of", null) : q.eq("kind", tx.kind);
  const { data, error: e2 } = await q.select("id");
  if (e2) throw e2;
  if (!data || data.length === 0) throw reject();
  if (!always) return 0;
  if (isBlankName(tx.merchant)) throw new Error("Only a named payee can be remembered as your account.");
  const key = (tx.merchant_key as string | null) || merchantKey(tx.merchant);
  const rule = await sb.from("own_accounts").insert({ user_id: tx.user_id, merchant_key: key });
  if (rule.error && rule.error.code !== "23505") throw rule.error; // already remembered
  let changed = 0;
  for (const [kind, s] of [["spend", "out"], ["income", "in"]] as const) {
    const r = await sb
      .from("transactions")
      .update({ kind: "transfer", counted_paise: 0, needs_check: false, transfer_side: s })
      .eq("merchant_key", key)
      .eq("kind", kind)
      .eq("status", "active")
      .select("id");
    if (r.error) throw r.error;
    changed += r.data?.length ?? 0;
  }
  return changed;
}

/**
 * "Not a transfer": puts a row Tally or the user turned into a transfer back as the spend or income it was,
 * with the other half of a pair, and stops Tally pairing or remembering it again.
 */
export async function unmarkTransfer(sb: SupabaseClient, txId: string): Promise<void> {
  const { data: tx, error } = await sb
    .from("transactions")
    .select("transfer_side, transfer_pair, merchant_key")
    .eq("id", txId)
    .maybeSingle();
  if (error) throw error;
  if (!tx) throw new Error("Transaction not found");
  if (!tx.transfer_side) throw new Error("Only transfers Tally made can be undone here.");
  const restore = async (id: string, side: string) => {
    const { data: row, error: e } = await sb.from("transactions").select("amount_paise").eq("id", id).maybeSingle();
    if (e) throw e;
    if (!row) return;
    const r = await sb
      .from("transactions")
      .update({
        kind: side === "in" ? "income" : "spend",
        counted_paise: row.amount_paise,
        transfer_side: null,
        transfer_pair: null,
        no_pair: true,
      })
      .eq("id", id)
      .eq("kind", "transfer");
    if (r.error) throw r.error;
  };
  if (tx.transfer_pair) {
    const { data: other } = await sb.from("transactions").select("transfer_side").eq("id", tx.transfer_pair).maybeSingle();
    if (other?.transfer_side) await restore(tx.transfer_pair, other.transfer_side);
  }
  await restore(txId, tx.transfer_side);
  if (tx.merchant_key) {
    const del = await sb.from("own_accounts").delete().eq("merchant_key", tx.merchant_key);
    if (del.error) throw del.error;
  }
}

/** "Looks right": clears the check flag. */
export async function confirmTransaction(sb: SupabaseClient, txId: string): Promise<void> {
  const { data, error } = await sb.from("transactions").update({ needs_check: false }).eq("id", txId).select("id");
  if (error) throw error;
  if (!data || data.length === 0) throw new Error("Transaction not found");
}
