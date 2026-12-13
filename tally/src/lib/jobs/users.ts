// No Next.js imports: shared by the daily cron (via ingest/runtime.ts) and scripts/daily-now.ts.
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Users the daily job visits: everyone with at least one transaction (a keyset walk over the
 * (user_id, occurred_on) index, one cheap query per user), plus users whose Gmail access expired
 * (they may have no transactions yet but still need the reconnect notice).
 */
export async function dailyUserIds(admin: SupabaseClient): Promise<string[]> {
  const ids = new Set<string>();
  let last = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const { data, error } = await admin.from("transactions").select("user_id").gt("user_id", last).order("user_id").limit(1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    last = data[0].user_id as string;
    ids.add(last);
  }
  const { data, error } = await admin.from("gmail_connections").select("user_id").eq("status", "expired");
  if (error) throw error;
  for (const r of data ?? []) ids.add(r.user_id as string);
  return [...ids];
}
