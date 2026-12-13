import type { SupabaseClient } from "@supabase/supabase-js";
import type { Category } from "../money/types";
import { merchantKey } from "../merchant";

export async function listCategories(sb: SupabaseClient): Promise<Category[]> {
  const { data, error } = await sb.from("categories").select("id, name, kind, sort, is_system").order("sort").order("name");
  if (error) throw error;
  return (data ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    sort: r.sort,
    isSystem: r.is_system,
  }));
}

function friendly(error: { code?: string; message: string }, name: string): Error {
  if (error.code === "23505") return new Error(`You already have a category called ${name}`);
  return new Error(error.message);
}

function cleanName(name: string): string {
  const n = name.trim();
  if (!n) throw new Error("Give the category a name");
  return n;
}

/** The category a merchant was last corrected to, or null when the user never taught us one. */
export async function categoryForMerchant(sb: SupabaseClient, merchant: string): Promise<string | null> {
  const key = merchantKey(merchant);
  if (!key) return null;
  const { data, error } = await sb.from("merchant_rules").select("category_id").eq("merchant_key", key).maybeSingle();
  if (error) throw error;
  return data?.category_id ?? null;
}

export async function createCategory(sb: SupabaseClient, rawName: string): Promise<Category> {
  const name = cleanName(rawName);
  const { data: userData } = await sb.auth.getUser();
  const userId = userData.user?.id;
  if (!userId) throw new Error("You are signed out. Sign in again.");
  const { data: last, error: e1 } = await sb
    .from("categories")
    .select("sort")
    .order("sort", { ascending: false })
    .limit(1);
  if (e1) throw e1;
  const sort = (last?.[0]?.sort ?? 0) + 1;
  const { data, error } = await sb
    .from("categories")
    .insert({ user_id: userId, name, kind: "spend", sort })
    .select("id, name, kind, sort, is_system")
    .single();
  if (error || !data) throw friendly(error ?? { message: "Could not create the category" }, name);
  return { id: data.id, name: data.name, kind: data.kind, sort: data.sort, isSystem: data.is_system };
}

export async function renameCategory(sb: SupabaseClient, id: string, rawName: string): Promise<void> {
  const name = cleanName(rawName);
  const { data, error } = await sb.from("categories").update({ name }).eq("id", id).select("id");
  if (error) throw friendly(error, name);
  if (!data?.length) throw new Error("Category not found");
}

/** Moves the category's transactions, rules and budget to Other, then deletes it. Atomic: one DB function. */
export async function deleteCategory(sb: SupabaseClient, id: string): Promise<void> {
  const { error } = await sb.rpc("delete_category", { p_id: id });
  if (error) throw new Error(error.message);
}
