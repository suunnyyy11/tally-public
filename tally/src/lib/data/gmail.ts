import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptToken, encryptToken } from "../crypto/token";
import { olderMonth, olderMonths } from "../ingest/read-from";

export type GmailStatus = "connected" | "expired" | "disconnected";

function tokenKey(): string {
  const k = process.env.TALLY_TOKEN_KEY;
  if (!k) throw new Error("TALLY_TOKEN_KEY is not set");
  return k;
}

/** Service-role only. Upserts the connection with an encrypted refresh token and status connected. */
export async function saveGmailConnection(
  admin: SupabaseClient,
  userId: string,
  refreshToken: string,
  email: string,
): Promise<void> {
  const { error } = await admin.from("gmail_connections").upsert(
    {
      user_id: userId,
      refresh_token_enc: encryptToken(refreshToken, tokenKey()),
      status: "connected",
      email,
      connected_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
  if (error) throw error;
}

/** Caller-scoped: reads the token-free status view. Null when never connected or disconnected. */
export async function getGmailStatus(
  sb: SupabaseClient,
): Promise<{
  status: GmailStatus;
  email: string | null;
  lastSyncedAt: string | null;
  /** Earliest date Tally reads from (YYYY-MM-DD); null until the first sync starts. */
  readFrom: string | null;
  /** Set while an older month the user asked for is still being read. */
  backfillFrom: string | null;
} | null> {
  const { data, error } = await sb
    .from("gmail_connection_status")
    .select("status, email, last_synced_at, read_from, backfill_from")
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    status: data.status,
    email: data.email,
    lastSyncedAt: data.last_synced_at,
    readFrom: data.read_from,
    backfillFrom: data.backfill_from,
  };
}

/**
 * Service-role only. Moves the read-from date back one month (to the 1st of the month before) and marks it for
 * the next sync. Returns the new date, or null when there is nothing to move (no first sync yet, or the
 * 12-month limit is reached). Only moves from the value it read, so two quick taps move it one month each.
 */
export async function requestOlderMonth(admin: SupabaseClient, userId: string, today: string): Promise<string | null> {
  const { data, error } = await admin.from("gmail_connections").select("read_from").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  const from = (data?.read_from as string | null) ?? null;
  if (!from) return null;
  const next = olderMonth(from, today);
  if (!next) return null;
  const upd = await admin
    .from("gmail_connections")
    .update({ read_from: next, backfill_from: next })
    .eq("user_id", userId)
    .eq("read_from", from)
    .select("user_id");
  if (upd.error) throw upd.error;
  return upd.data && upd.data.length > 0 ? next : null;
}

/**
 * Service-role only. Moves the read-from date back to `target` (the 1st of an earlier month, within 12 months) and
 * marks it for the next syncs. Returns the target, or null when it is not an allowed month or nothing moved.
 */
export async function requestReadFrom(admin: SupabaseClient, userId: string, today: string, target: string): Promise<string | null> {
  const { data, error } = await admin.from("gmail_connections").select("read_from").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  const from = (data?.read_from as string | null) ?? null;
  if (!from || !olderMonths(from, today).includes(target)) return null;
  const upd = await admin
    .from("gmail_connections")
    .update({ read_from: target, backfill_from: target })
    .eq("user_id", userId)
    .eq("read_from", from)
    .select("user_id");
  if (upd.error) throw upd.error;
  return upd.data && upd.data.length > 0 ? target : null;
}

/** Service-role only. Decrypted refresh token, or null when there is no connection. */
export async function loadRefreshToken(admin: SupabaseClient, userId: string): Promise<string | null> {
  const { data, error } = await admin
    .from("gmail_connections")
    .select("refresh_token_enc")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data ? decryptToken(data.refresh_token_enc, tokenKey()) : null;
}

export async function setGmailStatus(admin: SupabaseClient, userId: string, status: GmailStatus): Promise<void> {
  const { data, error } = await admin.from("gmail_connections").update({ status }).eq("user_id", userId).select("user_id");
  if (error) throw error;
  if (!data || data.length === 0) throw new Error("No Gmail connection to update");
}

export async function markSynced(admin: SupabaseClient, userId: string, at: string): Promise<void> {
  const { data, error } = await admin
    .from("gmail_connections")
    .update({ last_synced_at: at })
    .eq("user_id", userId)
    .select("user_id");
  if (error) throw error;
  if (!data || data.length === 0) throw new Error("No Gmail connection to update");
}

export async function disconnectGmail(admin: SupabaseClient, userId: string): Promise<void> {
  const { error } = await admin.from("gmail_connections").delete().eq("user_id", userId);
  if (error) throw error;
}

export const SYNC_LOCK_TTL_MS = 10 * 60 * 1000;

export type SyncLockClaim = { state: "claimed"; at: string } | { state: "busy" } | { state: "none" };

/**
 * Takes the per-user lock on ingest_locks: insert the row, or take over one older than 10 minutes.
 * Shared by Gmail sync and SMS ingest. "claimed" carries the timestamp written.
 */
export async function claimIngestLock(
  admin: SupabaseClient,
  userId: string,
  now: Date = new Date(),
): Promise<{ state: "claimed"; at: string } | { state: "busy" }> {
  const at = now.toISOString();
  const ins = await admin.from("ingest_locks").insert({ user_id: userId, started_at: at });
  if (!ins.error) return { state: "claimed", at };
  if (ins.error.code !== "23505") throw ins.error;
  const stale = new Date(now.getTime() - SYNC_LOCK_TTL_MS).toISOString();
  const { data, error } = await admin
    .from("ingest_locks")
    .update({ started_at: at })
    .eq("user_id", userId)
    .lt("started_at", stale)
    .select("user_id");
  if (error) throw error;
  return data && data.length > 0 ? { state: "claimed", at } : { state: "busy" };
}

/** Compare-and-clear: removes the lock only if it is still the one we took. */
export async function releaseIngestLock(admin: SupabaseClient, userId: string, claimedAt: string): Promise<void> {
  const { error } = await admin.from("ingest_locks").delete().eq("user_id", userId).eq("started_at", claimedAt);
  if (error) {
    console.error("releasing the ingest lock failed", error);
    throw error;
  }
}

/**
 * Takes the Gmail sync lock: the gmail_connections column lock (free, or held for over 10 minutes)
 * plus the shared ingest lock, so an SMS being applied for the same user blocks the sync and vice versa.
 * "claimed" carries the timestamp written; pass it to releaseSyncLock in a finally block.
 * "busy": someone else holds it. "none": no connection row.
 */
export async function claimSyncLock(admin: SupabaseClient, userId: string, now: Date = new Date()): Promise<SyncLockClaim> {
  const stale = new Date(now.getTime() - SYNC_LOCK_TTL_MS).toISOString();
  const at = now.toISOString();
  const { data, error } = await admin
    .from("gmail_connections")
    .update({ sync_started_at: at })
    .eq("user_id", userId)
    .or(`sync_started_at.is.null,sync_started_at.lt.${stale}`)
    .select("user_id");
  if (error) throw error;
  if (data && data.length > 0) {
    let shared;
    try {
      shared = await claimIngestLock(admin, userId, now);
    } catch (e) {
      await releaseColumnLock(admin, userId, at).catch(() => {});
      throw e;
    }
    if (shared.state === "busy") {
      await releaseColumnLock(admin, userId, at).catch(() => {});
      return { state: "busy" };
    }
    return { state: "claimed", at };
  }
  const { data: row, error: e2 } = await admin.from("gmail_connections").select("user_id").eq("user_id", userId).maybeSingle();
  if (e2) throw e2;
  return { state: row ? "busy" : "none" };
}

async function releaseColumnLock(admin: SupabaseClient, userId: string, claimedAt: string): Promise<void> {
  const { error } = await admin
    .from("gmail_connections")
    .update({ sync_started_at: null })
    .eq("user_id", userId)
    .eq("sync_started_at", claimedAt);
  if (error) throw error;
}

/** Clears both locks, each only if it is still the one we took (a stale takeover by someone else stays in place). */
export async function releaseSyncLock(admin: SupabaseClient, userId: string, claimedAt: string): Promise<void> {
  const results = await Promise.allSettled([
    releaseColumnLock(admin, userId, claimedAt),
    releaseIngestLock(admin, userId, claimedAt),
  ]);
  const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
  if (failed) {
    console.error("releasing the sync lock failed", failed.reason);
    throw failed.reason;
  }
}

/** Best-effort: tell Google to revoke the refresh token. Never throws; short timeout. */
export async function revokeGoogleToken(refreshToken: string): Promise<void> {
  try {
    await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken }).toString(),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    /* ignore */
  }
}

/** Revokes at Google (best effort), then deletes the stored connection. */
export async function revokeAndDisconnect(admin: SupabaseClient, userId: string): Promise<void> {
  try {
    const token = await loadRefreshToken(admin, userId);
    if (token) await revokeGoogleToken(token);
  } catch {
    /* an undecryptable token must not block disconnecting */
  }
  await disconnectGmail(admin, userId);
}
