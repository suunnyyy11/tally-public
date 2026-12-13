"use server";

import { redirect } from "next/navigation";
import { dismissHeadsUp } from "@/lib/data/alerts";
import { createServerSupabase } from "@/lib/supabase/server";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { requestOlderMonth, requestReadFrom, revokeAndDisconnect } from "@/lib/data/gmail";
import { monthLabel } from "@/lib/ingest/read-from";
import {
  confirmSubscription,
  dismissSubscription,
  editSubscription,
  SubscriptionError,
  type SubEdit,
} from "@/lib/data/subscriptions";
import { getSyncRuntime, INTERACTIVE_SYNC_MS } from "@/lib/ingest/runtime";
import { createSmsToken, revokeSmsToken } from "@/lib/ingest/sms";
import { dismissByDedupeKey, dismissNotification, markAllRead, markRead } from "@/lib/data/notifications";
import { revalidatePath } from "next/cache";
import { hasConsent } from "@/lib/consent";
import {
  addQuickTransaction,
  confirmTransaction,
  markTransfer,
  unmarkTransfer,
  deleteTransaction, editTransaction,
  firstTransactionDate,
  listTransactions,
  setTransactionCategory,
} from "@/lib/data/transactions";
import type { TxEdit } from "@/lib/data/transactions";
import { listBudgets, setBudget, setBudgets, suggestionsFromHistory } from "@/lib/data/budgets";
import { parseAmountToPaise } from "@/lib/money/format";
import { lastCompleteMonths, monthKey, todayIST } from "@/lib/money/dates";
import { createCategory, deleteCategory, listCategories, renameCategory } from "@/lib/data/categories";

export async function quickAddAction(input: { amount: string; categoryId: string; note?: string }) {
  const sb = await createServerSupabase();
  return addQuickTransaction(sb, { amount: input.amount, categoryId: input.categoryId, note: input.note });
}

export async function undoQuickAddAction(id: string): Promise<boolean> {
  const sb = await createServerSupabase();
  return deleteTransaction(sb, id, "quick");
}

export async function setCategoryAction(txId: string, categoryId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const sb = await createServerSupabase();
  try {
    await setTransactionCategory(sb, txId, categoryId);
    revalidatePath("/");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not change the category" };
  }
}

async function txAction(fn: (sb: Awaited<ReturnType<typeof createServerSupabase>>) => Promise<void>, fallback: string): Promise<Result> {
  const sb = await createServerSupabase();
  try {
    await fn(sb);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    console.error(fallback, e);
    return { ok: false, error: e instanceof Error && e.message.startsWith("Only") ? e.message : fallback };
  }
}

export async function dismissHeadsUpAction(id: string): Promise<Result> {
  return txAction((sb) => dismissHeadsUp(sb, id), "Could not hide that");
}

export async function markTransferAction(id: string, always = false): Promise<Result> {
  return txAction(async (sb) => {
    await markTransfer(sb, id, always);
  }, "Couldn't mark that as a transfer. Try again.");
}

export async function unmarkTransferAction(id: string): Promise<Result> {
  return txAction((sb) => unmarkTransfer(sb, id), "Couldn't undo that. Try again.");
}

export async function confirmTxAction(id: string): Promise<Result> {
  return txAction((sb) => confirmTransaction(sb, id), "Couldn't save. Try again.");
}

export async function editTxAction(id: string, edit: TxEdit): Promise<Result> {
  const sb = await createServerSupabase();
  try {
    await editTransaction(sb, id, edit);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error && !("code" in e) ? e.message : "Could not save that." };
  }
}

/**
 * Deletes any entry, typed in or read from email. The email stays marked as read, so a later sync does not add
 * the entry back.
 */
export async function deleteTxAction(id: string): Promise<boolean> {
  const sb = await createServerSupabase();
  const ok = await deleteTransaction(sb, id);
  revalidatePath("/", "layout");
  return ok;
}

export async function deleteQuickTransactionAction(id: string): Promise<boolean> {
  const sb = await createServerSupabase();
  const ok = await deleteTransaction(sb, id, "quick");
  revalidatePath("/");
  return ok;
}

type Result = { ok: true } | { ok: false; error: string };

async function categoryAction(fn: (sb: Awaited<ReturnType<typeof createServerSupabase>>) => Promise<void>): Promise<Result> {
  const sb = await createServerSupabase();
  try {
    await fn(sb);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

export async function createCategoryAction(name: string): Promise<Result> {
  return categoryAction(async (sb) => void (await createCategory(sb, name)));
}
export async function renameCategoryAction(id: string, name: string): Promise<Result> {
  return categoryAction((sb) => renameCategory(sb, id, name));
}
export async function deleteCategoryAction(id: string): Promise<Result> {
  return categoryAction((sb) => deleteCategory(sb, id));
}


/** Re-parses on the server. Empty or 0 removes the budget; otherwise whole rupees (rounded down). */
export async function saveBudgetAction(categoryId: string, raw: string): Promise<Result & { removed?: boolean; rupees?: number }> {
  const text = String(raw ?? "");
  const cleaned = text.replace(/[₹,\s]/g, "");
  let paise = 0;
  if (cleaned !== "" && !/^0+(\.0*)?$/.test(cleaned)) {
    const parsed = parseAmountToPaise(text);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    paise = Math.floor(parsed.paise / 100) * 100;
    if (paise === 0) return { ok: false, error: "Enter at least ₹1, or clear the box to remove the budget" };
  }
  const res = await categoryAction((sb) => setBudget(sb, categoryId, paise));
  return res.ok ? { ok: true, removed: paise === 0, rupees: paise / 100 } : res;
}

/** Fills budgets from the user's own history, only when they have none. Computed on the server. */
export async function applySuggestedBudgetsAction(): Promise<Result> {
  return categoryAction(async (sb) => {
    if ((await listBudgets(sb)).length > 0) throw new Error("You already have budgets");
    const today = todayIST();
    const from = `${monthKey(lastCompleteMonths(today, 3)[2])}-01`;
    const [txs, cats, firstDate] = await Promise.all([
      listTransactions(sb, from, today),
      listCategories(sb),
      firstTransactionDate(sb),
    ]);
    const spendIds = new Set(cats.filter((c) => c.kind === "spend").map((c) => c.id));
    const suggestions = suggestionsFromHistory(txs, today, firstDate, spendIds);
    if (Object.keys(suggestions).length === 0) throw new Error("Not enough history for suggestions yet");
    await setBudgets(sb, suggestions);
  });
}

export type SyncNowResult =
  | { ok: true; status: "ok" | "expired"; added: number; linked: number; flagged: number; processed: number; warning?: string }
  | { ok: false; error: string };

export async function syncNowAction(): Promise<SyncNowResult> {
  try {
    const rt = getSyncRuntime();
    const userId = await rt.currentUserId();
    if (!userId) return { ok: false, error: "Please sign in again." };
    const r = await rt.syncOne(userId, { deadlineMs: INTERACTIVE_SYNC_MS });
    if (!r) return { ok: false, error: "Gmail is not connected." };
    if (r.status === "busy") return { ok: false, error: "A sync is already running." };
    revalidatePath("/", "layout");
    return { ok: true, status: r.status, added: r.added, linked: r.linked, flagged: r.flagged, processed: r.processed, warning: r.error };
  } catch (e) {
    console.error("sync now failed", e);
    return { ok: false, error: "Sync did not finish. Try again in a minute." };
  }
}

/** Asks the next syncs to read older email, back to the start of `month` (YYYY-MM-01, within 12 months). */
export async function readFromMonthAction(month: string): Promise<{ ok: true; month: string } | { ok: false; error: string }> {
  try {
    const userId = await getSyncRuntime().currentUserId();
    if (!userId) return { ok: false, error: "Please sign in again." };
    if (!/^\d{4}-\d{2}-01$/.test(month)) return { ok: false, error: "Pick a month." };
    const next = await requestReadFrom(createAdminSupabase(), userId, todayIST(), month);
    if (!next) return { ok: false, error: "Pick a month in the last 12 months, before the one already read." };
    revalidatePath("/settings");
    return { ok: true, month: monthLabel(next) };
  } catch (e) {
    console.error("read from month failed", e);
    return { ok: false, error: "Could not do that. Try again in a minute." };
  }
}

/** Asks the next syncs to read one more month of older email. */
export async function readOlderMonthAction(): Promise<{ ok: true; month: string } | { ok: false; error: string }> {
  try {
    const userId = await getSyncRuntime().currentUserId();
    if (!userId) return { ok: false, error: "Please sign in again." };
    const next = await requestOlderMonth(createAdminSupabase(), userId, todayIST());
    if (!next) return { ok: false, error: "Tally reads up to 12 months back." };
    revalidatePath("/settings");
    return { ok: true, month: monthLabel(next) };
  } catch (e) {
    console.error("read older month failed", e);
    return { ok: false, error: "Could not do that. Try again in a minute." };
  }
}

export async function disconnectGmailAction(): Promise<Result> {
  try {
    const userId = await getSyncRuntime().currentUserId();
    if (!userId) return { ok: false, error: "Please sign in again." };
    await revokeAndDisconnect(createAdminSupabase(), userId);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    console.error("disconnect failed", e);
    return { ok: false, error: "Could not disconnect Gmail. Try again." };
  }
}

/** Creates (or replaces) the UPI SMS forwarding token. The token is returned once and only its hash is stored. */
export async function createSmsTokenAction(): Promise<{ ok: true; token: string } | { ok: false; error: string; needsConsent?: undefined } | { ok: false; needsConsent: true }> {
  let userId: string | null;
  let agreed = false;
  try {
    userId = await getSyncRuntime().currentUserId();
    if (!userId) return { ok: false, error: "Please sign in again." };
    agreed = await hasConsent(await createServerSupabase(), userId);
  } catch (e) {
    console.error("create sms token failed", e);
    return { ok: false, error: "Could not create the link. Try again." };
  }
  if (!agreed) return { ok: false, needsConsent: true };
  try {
    const token = await createSmsToken(createAdminSupabase(), userId);
    revalidatePath("/settings");
    return { ok: true, token };
  } catch (e) {
    console.error("create sms token failed", e);
    return { ok: false, error: "Could not create the link. Try again." };
  }
}

export async function turnOffSmsAction(): Promise<Result> {
  try {
    const userId = await getSyncRuntime().currentUserId();
    if (!userId) return { ok: false, error: "Please sign in again." };
    await revokeSmsToken(createAdminSupabase(), userId);
    revalidatePath("/settings");
    return { ok: true };
  } catch (e) {
    console.error("turn off sms failed", e);
    return { ok: false, error: "Could not turn it off. Try again." };
  }
}

/** Deletes the signed-in user and everything they own (cascade), then signs out and goes to /login. */
export async function deleteAccountAction(confirmation: string): Promise<{ ok: false; error: string }> {
  if (typeof confirmation !== "string" || confirmation.trim().toLowerCase() !== "delete") return { ok: false, error: "Type delete to confirm." };
  try {
    const sb = await createServerSupabase();
    const { data } = await sb.auth.getUser();
    if (!data.user) return { ok: false, error: "Please sign in again." };
    const admin = createAdminSupabase();
    await revokeAndDisconnect(admin, data.user.id);
    const { error } = await admin.auth.admin.deleteUser(data.user.id);
    if (error) throw error;
    try {
      await sb.auth.signOut();
    } catch {
      /* the user is gone; the stale cookie is rejected by the next request anyway */
    }
  } catch (e) {
    console.error("delete account failed", e);
    return { ok: false, error: "Could not delete the account. Try again." };
  }
  redirect("/login");
}

async function subAction(fn: (sb: Awaited<ReturnType<typeof createServerSupabase>>) => Promise<void>, fallback: string): Promise<Result> {
  const sb = await createServerSupabase();
  try {
    await fn(sb);
    revalidatePath("/subscriptions");
    return { ok: true };
  } catch (e) {
    if (e instanceof SubscriptionError) return { ok: false, error: e.message };
    console.error(fallback, e);
    return { ok: false, error: fallback };
  }
}

export async function confirmSubscriptionAction(id: string): Promise<Result> {
  if (typeof id !== "string") return { ok: false, error: "That subscription is not valid." };
  return subAction((sb) => confirmSubscription(sb, id), "Couldn't confirm that subscription. Try again.");
}

export async function dismissSubscriptionAction(id: string): Promise<Result> {
  if (typeof id !== "string") return { ok: false, error: "That subscription is not valid." };
  return subAction((sb) => dismissSubscription(sb, id), "Couldn't dismiss that subscription. Try again.");
}

export async function editSubscriptionAction(id: string, edit: SubEdit): Promise<Result> {
  if (typeof id !== "string" || typeof edit !== "object" || edit === null) return { ok: false, error: "That subscription is not valid." };
  // Server actions take client input: pass on only well-typed fields.
  const clean: SubEdit = {};
  if (edit.name !== undefined) {
    if (typeof edit.name !== "string") return { ok: false, error: "Give the subscription a name." };
    clean.name = edit.name;
  }
  if (edit.nextRenewal !== undefined) {
    if (typeof edit.nextRenewal !== "string") return { ok: false, error: "Enter the renewal date as a real date, like 2027-01-05." };
    clean.nextRenewal = edit.nextRenewal;
  }
  if (edit.amountPaise !== undefined) {
    if (typeof edit.amountPaise !== "string" && typeof edit.amountPaise !== "number") return { ok: false, error: "Enter a valid amount, like 250 or 49.50" };
    clean.amountPaise = edit.amountPaise;
  }
  if (edit.cycle !== undefined) clean.cycle = edit.cycle; // checked against the enum in editSubscription
  return subAction((sb) => editSubscription(sb, id, clean), "Couldn't save your changes. Try again.");
}

const isId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id);

async function notifyAction(fn: (sb: Awaited<ReturnType<typeof createServerSupabase>>) => Promise<void>, fallback: string): Promise<Result> {
  const sb = await createServerSupabase();
  try {
    await fn(sb);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    console.error(fallback, e);
    return { ok: false, error: fallback };
  }
}

export async function markNotificationReadAction(id: string): Promise<Result> {
  if (!isId(id)) return { ok: false, error: "That notification is not valid." };
  return notifyAction((sb) => markRead(sb, id), "Couldn't mark that as read. Try again.");
}

export async function markAllNotificationsReadAction(): Promise<Result> {
  return notifyAction((sb) => markAllRead(sb), "Couldn't mark everything as read. Try again.");
}

export async function dismissNotificationAction(id: string): Promise<Result> {
  if (!isId(id)) return { ok: false, error: "That notification is not valid." };
  return notifyAction((sb) => dismissNotification(sb, id), "Couldn't dismiss that. Try again.");
}

/**
 * Dismisses a Home "Worth a look" card. If the daily job already sent it as a notification, that
 * notification is dismissed too (so it stays gone); otherwise `matched` is false and the card is only hidden in the page.
 */
export async function dismissSuggestionAction(dedupeKey: string): Promise<{ ok: true; matched: boolean } | { ok: false; error: string }> {
  if (typeof dedupeKey !== "string" || dedupeKey.length === 0 || dedupeKey.length > 300) return { ok: false, error: "That suggestion is not valid." };
  const sb = await createServerSupabase();
  try {
    const matched = await dismissByDedupeKey(sb, dedupeKey);
    revalidatePath("/", "layout");
    return { ok: true, matched };
  } catch (e) {
    console.error("dismiss suggestion failed", e);
    return { ok: false, error: "Couldn't dismiss that. Try again." };
  }
}
