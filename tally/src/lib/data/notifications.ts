import type { SupabaseClient } from "@supabase/supabase-js";
import type { NotificationKind } from "../suggest/rules";

export type AppNotification = {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  href: string | null;
  createdAt: string;
  readAt: string | null;
};

const COLUMNS = "id, kind, title, body, href, created_at, read_at";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toNotification(r: any): AppNotification {
  return { id: r.id, kind: r.kind, title: r.title, body: r.body, href: r.href, createdAt: r.created_at, readAt: r.read_at };
}

/** The signed-in user's notifications that are not dismissed, newest first (RLS-scoped client). */
export async function listNotifications(sb: SupabaseClient, opts: { limit: number }): Promise<AppNotification[]> {
  const { data, error } = await sb
    .from("notifications")
    .select(COLUMNS)
    .is("dismissed_at", null)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(Math.max(1, opts.limit));
  if (error) throw error;
  return (data ?? []).map(toNotification);
}

/** Unread and not dismissed. */
export async function unreadCount(sb: SupabaseClient): Promise<number> {
  const { count, error } = await sb
    .from("notifications")
    .select("id", { count: "exact", head: true })
    .is("read_at", null)
    .is("dismissed_at", null);
  if (error) throw error;
  return count ?? 0;
}

export async function markRead(sb: SupabaseClient, id: string): Promise<void> {
  const { error } = await sb.from("notifications").update({ read_at: new Date().toISOString() }).eq("id", id).is("read_at", null);
  if (error) throw error;
}

export async function markAllRead(sb: SupabaseClient): Promise<void> {
  const { error } = await sb.from("notifications").update({ read_at: new Date().toISOString() }).is("read_at", null);
  if (error) throw error;
}

/** Hides a notification for good. Its dedupe key stays, so it is never created again. */
export async function dismissNotification(sb: SupabaseClient, id: string): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await sb.from("notifications").update({ dismissed_at: now, read_at: now }).eq("id", id).is("dismissed_at", null);
  if (error) throw error;
}

/** Undismissed suggestion-type notifications (everything except recap, gmail and ai), newest first. */
export async function activeSuggestions(sb: SupabaseClient, limit: number): Promise<AppNotification[]> {
  const { data, error } = await sb
    .from("notifications")
    .select(COLUMNS)
    .is("dismissed_at", null)
    .not("kind", "in", "(recap,gmail,ai)")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(Math.max(1, limit));
  if (error) throw error;
  return (data ?? []).map(toNotification);
}

export type UnreadSummary = {
  count: number;
  newest: { id: string; title: string; createdAt: string } | null;
  /** Only with `since`: unread, undismissed items created after it. */
  newCount?: number;
};

/**
 * What the bell needs: how many are unread, and the newest unread one. With `since` (a created_at
 * exactly as an earlier call returned it) also how many unread items are newer than that.
 */
export async function unreadSummary(sb: SupabaseClient, opts: { since?: string } = {}): Promise<UnreadSummary> {
  const sinceQuery = opts.since === undefined
    ? Promise.resolve(null)
    : sb.from("notifications").select("id", { count: "exact", head: true }).is("read_at", null).is("dismissed_at", null).gt("created_at", opts.since);
  const [count, newest, since] = await Promise.all([
    unreadCount(sb),
    sb.from("notifications").select("id, title, created_at").is("read_at", null).is("dismissed_at", null)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1),
    sinceQuery,
  ]);
  if (newest.error) throw newest.error;
  if (since?.error) throw since.error;
  const row = newest.data?.[0];
  const out: UnreadSummary = { count, newest: row && count > 0 ? { id: row.id, title: row.title, createdAt: row.created_at } : null };
  if (since) out.newCount = since.count ?? 0;
  return out;
}

/** Dismisses the signed-in user's notification with this dedupe key. False when there is none (or it is not theirs). */
export async function dismissByDedupeKey(sb: SupabaseClient, dedupeKey: string): Promise<boolean> {
  const now = new Date().toISOString();
  const { data, error } = await sb.from("notifications").update({ dismissed_at: now, read_at: now })
    .eq("dedupe_key", dedupeKey).is("dismissed_at", null).select("id");
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}

/** Dedupe keys the user has dismissed, so a live suggestion they dismissed stays gone. */
export async function dismissedDedupeKeys(sb: SupabaseClient): Promise<Set<string>> {
  const { data, error } = await sb.from("notifications").select("dedupe_key").not("dismissed_at", "is", null).order("dismissed_at", { ascending: false }).limit(1000);
  if (error) throw error;
  return new Set((data ?? []).map((r: { dedupe_key: string }) => r.dedupe_key));
}
