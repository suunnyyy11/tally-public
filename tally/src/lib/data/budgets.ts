import type { SupabaseClient } from "@supabase/supabase-js";
import type { Budget, Tx } from "../money/types";
import { usualMonthlyByCategory } from "../money/usual";

export async function listBudgets(sb: SupabaseClient): Promise<Budget[]> {
  const { data, error } = await sb.from("budgets").select("category_id, monthly_paise");
  if (error) throw error;
  return (data ?? []).map((r) => ({ categoryId: r.category_id, monthlyPaise: Number(r.monthly_paise) }));
}

async function currentUserId(sb: SupabaseClient): Promise<string> {
  const { data } = await sb.auth.getUser();
  const id = data.user?.id;
  if (!id) throw new Error("You are signed out. Sign in again.");
  return id;
}

function checkPaise(p: number): void {
  if (!Number.isInteger(p) || p < 0) throw new Error("Budget must be a whole number of paise, zero or more");
}

async function assertSpendCategories(sb: SupabaseClient, ids: string[]): Promise<void> {
  const { data, error } = await sb.from("categories").select("id, kind").in("id", ids);
  if (error) throw new Error("Could not check the category. Try again.");
  const kinds = new Map((data ?? []).map((c) => [c.id as string, c.kind as string]));
  for (const id of ids) {
    const kind = kinds.get(id);
    if (!kind) throw new Error("That category no longer exists.");
    if (kind !== "spend") throw new Error("Income can't have a budget.");
  }
}

function friendlyBudgetError(error: { code?: string; message: string }): Error {
  if (error.code === "23503") return new Error("That category no longer exists.");
  return new Error("Could not save the budget. Try again.");
}

/** Upserts the budget for a category. 0 removes it. A category that is not yours is rejected by the FK/RLS. */
export async function setBudget(sb: SupabaseClient, categoryId: string, monthlyPaise: number): Promise<void> {
  checkPaise(monthlyPaise);
  const userId = await currentUserId(sb);
  if (monthlyPaise === 0) {
    const { error } = await sb.from("budgets").delete().eq("user_id", userId).eq("category_id", categoryId);
    if (error) throw friendlyBudgetError(error);
    return;
  }
  await assertSpendCategories(sb, [categoryId]);
  const { error } = await sb
    .from("budgets")
    .upsert({ user_id: userId, category_id: categoryId, monthly_paise: monthlyPaise }, { onConflict: "user_id,category_id" });
  if (error) throw friendlyBudgetError(error);
}

/** Upserts many budgets in one statement (all or nothing). Amounts must be > 0. */
export async function setBudgets(sb: SupabaseClient, byCategory: Record<string, number>): Promise<void> {
  const entries = Object.entries(byCategory);
  if (entries.length === 0) return;
  for (const [, p] of entries) {
    checkPaise(p);
    if (p === 0) throw new Error("Use setBudget to remove a budget");
  }
  const userId = await currentUserId(sb);
  await assertSpendCategories(sb, entries.map(([id]) => id));
  const { error } = await sb
    .from("budgets")
    .upsert(
      entries.map(([category_id, monthly_paise]) => ({ user_id: userId, category_id, monthly_paise })),
      { onConflict: "user_id,category_id" },
    );
  if (error) throw friendlyBudgetError(error);
}

/** usual x 1.05 rounded to the nearest Rs 500, minimum Rs 500. Categories with no usual spend are skipped. */
export function suggestedBudgets(usualMonthlyByCategory: Record<string, number> | null): Record<string, number> {
  const out: Record<string, number> = {};
  if (!usualMonthlyByCategory) return out;
  for (const [id, usual] of Object.entries(usualMonthlyByCategory)) {
    if (!(usual > 0)) continue;
    out[id] = Math.max(50000, Math.round((usual * 1.05) / 50000) * 50000);
  }
  return out;
}

/**
 * Suggested budgets for spend categories, from the user's history.
 * The single source for both the Budgets page (whether to offer) and the save action (what to write),
 * so a partial first month (firstDate) is skipped the same way in both.
 */
export function suggestionsFromHistory(
  txs: Tx[],
  today: string,
  firstDate: string | null,
  spendIds: Set<string>,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(suggestedBudgets(usualMonthlyByCategory(txs, today, firstDate))).filter(([id]) => spendIds.has(id)),
  );
}
