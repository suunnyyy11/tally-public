// Server-only: builds the real Gmail source + extractor for a user and exposes a test seam for route handlers.
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadRefreshToken } from "@/lib/data/gmail";
import { todayIST } from "@/lib/money/dates";
import { lazyExtractor, type Extractor } from "./extract";
import { googleGmailSource } from "./gmail";
import { syncUser, type SyncResult } from "./sync";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RecapWriter } from "@/lib/recap/writer";
import { drainAllPending, purgeStalePending } from "./pending";
import { buildExtractor, buildRecapWriter } from "@/lib/ai/build";
import { cronMinUserMs, llmConfig } from "@/lib/ai/config";
import { SMS_REQUEST_BUDGET_MS } from "./sms";
import { dailyUserIds } from "@/lib/jobs/users";

export { newAnthropic } from "@/lib/ai/anthropic";

/** Emails read side by side when Claude is the only AI (the local model works through one at a time). */
export const CLAUDE_SYNC_LANES = 4;
/**
 * Least gap between the starts of two Claude calls: about 43 a minute, under the 50 requests a minute of
 * Anthropic's entry tier, with room for an SMS or a recap arriving at the same time.
 */
export const CLAUDE_MIN_GAP_MS = 1_400;

/** How a sync paces its AI calls for the configured provider. Only Claude alone runs in parallel. */
function syncPace(): { lanes: number; minGapMs: number } {
  try {
    if (llmConfig().provider === "anthropic") return { lanes: CLAUDE_SYNC_LANES, minGapMs: CLAUDE_MIN_GAP_MS };
  } catch {
    // A bad AI config fails later, in extract(), on the usual path.
  }
  return { lanes: 1, minGapMs: 0 };
}

/** A user-started sync (the Sync button, POST /api/sync) reads for at most this long. */
export const INTERACTIVE_SYNC_MS = 50_000;
/** The cron does not start a user with less than this left: one worst-case Claude email (extraction timeout x 2 retries + writes). */
export const CRON_MIN_USER_MS = 60_000;

/** The same, for the configured AI provider (Claude 60 s, local 140 s, auto 180 s). Throws on a bad AI config. */
export function cronMinUserMsForProvider(): number {
  return cronMinUserMs(llmConfig());
}

export interface SyncRuntime {
  /** The signed-in user's id, or null when there is no session. */
  currentUserId(): Promise<string | null>;
  /** Users whose Gmail connection status is `connected`. */
  connectedUserIds(): Promise<string[]>;
  /**
   * Runs one sync. Null when the user has no Gmail connection. `deadlineMs` bounds the run; it stops cleanly
   * and the next sync continues where it left off.
   */
  syncOne(userId: string, opts?: { deadlineMs?: number }): Promise<SyncResult | null>;
}

const realRuntime: SyncRuntime = {
  async currentUserId() {
    const sb = await createServerSupabase();
    const { data } = await sb.auth.getUser();
    return data.user?.id ?? null;
  },
  async connectedUserIds() {
    const { data, error } = await createAdminSupabase().from("gmail_connections").select("user_id").eq("status", "connected");
    if (error) throw error;
    return (data ?? []).map((r) => r.user_id as string);
  },
  async syncOne(userId, opts) {
    const admin = createAdminSupabase();
    const token = await loadRefreshToken(admin, userId);
    if (!token) return null;
    const now = new Date();
    return syncUser({
      admin,
      userId,
      gmail: googleGmailSource(token),
      extractor: buildExtractor(admin),
      today: todayIST(now),
      nowIso: now.toISOString(),
      deadlineMs: opts?.deadlineMs,
      ...syncPace(),
    });
  },
};

let override: SyncRuntime | null = null;

/** Tests only: replace the runtime used by the sync routes and settings actions; pass null to restore. */
export function setSyncDepsForTest(rt: SyncRuntime | null): void {
  override = rt;
}

export function getSyncRuntime(): SyncRuntime {
  return override ?? realRuntime;
}

export interface SmsRuntime {
  admin(): SupabaseClient;
  extractor(): Extractor;
  now(): Date;
  sleep?: (ms: number) => Promise<void>;
  /** Request budget (the real runtime sets the route's 45 s; tests pass a shorter one). */
  budgetMs?: number;
}

const realSms: SmsRuntime = {
  admin: () => createAdminSupabase(),
  extractor: () => buildExtractor(createAdminSupabase()),
  now: () => new Date(),
  // The request budget is the route's (maxDuration 60 s), whatever the provider: an extraction that would run
  // past it (a slow local model) is abandoned and the SMS stays queued (202), drained by the next sync or cron.
  budgetMs: SMS_REQUEST_BUDGET_MS,
};

let smsOverride: SmsRuntime | null = null;

/** Tests only: replace the SMS route's admin client, extractor and clock; pass null to restore. */
export function setSmsDepsForTest(rt: SmsRuntime | null): void {
  smsOverride = rt;
}

export function getSmsRuntime(): SmsRuntime {
  return smsOverride ?? realSms;
}

export interface DailyRuntime {
  admin(): SupabaseClient;
  /** Users with at least one transaction (Gmail or not). */
  userIds(): Promise<string[]>;
  writer(): RecapWriter;
  now(): Date;
  /** Milliseconds clock for the time budget; defaults to Date.now. */
  clock?: () => number;
  /** Drains queued SMS for every user within the given budget. */
  drainSms(budgetMs: number): Promise<void>;
  /** Drops every user's queued SMS older than 14 days. Optional so test runtimes never touch shared rows. */
  purgeSms?(now: Date): Promise<number>;
}

export { dailyUserIds };

const realDaily: DailyRuntime = {
  admin: () => createAdminSupabase(),
  userIds: () => dailyUserIds(createAdminSupabase()),
  writer: () => buildRecapWriter(createAdminSupabase()),
  now: () => new Date(),
  async drainSms(budgetMs) {
    const sms = getSmsRuntime();
    await drainAllPending(sms.admin(), { extractor: () => lazyExtractor(() => sms.extractor()), now: () => sms.now() }, { budgetMs });
  },
  purgeSms: (now) => purgeStalePending(createAdminSupabase(), now),
};

let dailyOverride: DailyRuntime | null = null;

/** Tests only: replace the daily cron's users, clock, writer and SMS drain; pass null to restore. */
export function setDailyDepsForTest(rt: DailyRuntime | null): void {
  dailyOverride = rt;
}

export function getDailyRuntime(): DailyRuntime {
  return dailyOverride ?? realDaily;
}
