import { createHash, randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { claimIngestLock, releaseIngestLock } from '@/lib/data/gmail';
import { toISTDate } from '@/lib/money/dates';
import type { Extractor } from './extract';
import { sanitizeText } from './clean';
import { drainPending, processMessage, queueSms, SMS_PER_HOUR, smsCountLastHour, smsMessageId, unqueueSms } from './pending';

export { SMS_PER_HOUR, SMS_SENDER, upiRef } from './pending';
export const SMS_MAX_CHARS = 1000;

// ---- filter -------------------------------------------------------------------------------------

const UPI_MENTION =
  /\bUPI\b|\bVPA\b|@(?:ok[a-z]+|ybl|ibl|axl|paytm|upi|apl|axisbank|hdfcbank|icici|sbi|postbank|pnb|barodampay)\b/i;
const STRONG_DEBIT = /\b(?:debited|deducted|paid|dr\.?)\b/i;
const WEAK_DEBIT = /\bsent\b/i;
const NEGATIVE: RegExp[] = [
  /\botp\b|one[- ]time password|verification code/i,
  /will be (?:auto[- ]?)?debited|to be debited|scheduled (?:on|for)/i,
  /mandate[^.]{0,60}(?:creat|regist|set ?up|approv|revok|paus|modif|cancel)|(?:creat|regist|set ?up|approv)\w*[^.]{0,30}mandate/i,
  /collect request|requested (?:money|rs|inr|₹)|has requested|requesting (?:money|rs|inr|₹)|pay request|approve (?:the )?request/i,
  /could not be processed|couldn't be processed|failed|declined|unsuccessful|not successful|reversed|reversal|refund|cashback/i,
  /\b(?:received|credited (?:to|in) your|credited with)\b/i,
];

/** True only for an SMS reporting a completed UPI debit; everything else is ignored. */
export function isUpiDebitSms(text: string): boolean {
  if (!UPI_MENTION.test(text)) return false;
  if (NEGATIVE.some((r) => r.test(text))) return false;
  if (STRONG_DEBIT.test(text)) return true;
  if (!WEAK_DEBIT.test(text)) return false;
  // "sent" alone is weak; a credit alert can say "sent by", so require no credit wording.
  return !/\bcredited\b/i.test(text);
}

// ---- tokens -------------------------------------------------------------------------------------

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Replaces the user's forwarding token. Returns the new token; only its SHA-256 is stored. */
export async function createSmsToken(admin: SupabaseClient, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const { error } = await admin
    .from('sms_tokens')
    .upsert({ user_id: userId, token_hash: hashToken(token), created_at: new Date().toISOString() }, { onConflict: 'user_id' });
  if (error) throw error;
  return token;
}

export async function revokeSmsToken(admin: SupabaseClient, userId: string): Promise<void> {
  const { error } = await admin.from('sms_tokens').delete().eq('user_id', userId);
  if (error) throw error;
}

/** Caller-scoped is impossible (no grants), so the settings page asks through the admin client. */
export async function hasSmsToken(admin: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await admin.from('sms_tokens').select('user_id').eq('user_id', userId).maybeSingle();
  if (error) throw error;
  return !!data;
}

export async function userIdForToken(admin: SupabaseClient, token: string): Promise<string | null> {
  if (!token) return null;
  const { data, error } = await admin.from('sms_tokens').select('user_id').eq('token_hash', hashToken(token)).maybeSingle();
  if (error) throw error;
  return (data?.user_id as string | undefined) ?? null;
}

// ---- ingest -------------------------------------------------------------------------------------

/** The whole request (lock wait, extraction, drain) stays within this; the route's maxDuration is 60 s. */
export const SMS_REQUEST_BUDGET_MS = 45_000;

export type SmsDeps = {
  admin: SupabaseClient;
  extractor: Extractor;
  now: () => Date;
  /** Waits between lock retries; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  /** Request budget in ms (default 45 s). Checked before each extraction; an extraction still running at the end is abandoned. */
  budgetMs?: number;
  /** Millisecond clock for the budget; defaults to Date.now. */
  clock?: () => number;
};

export type SmsResult =
  | { kind: 'logged'; added: number; linked: number; flagged: boolean }
  | { kind: 'ignored'; reason: 'duplicate' | 'no_transaction' | 'unreadable' }
  | { kind: 'rate_limited' }
  /** Saved in sms_pending (lock busy, extractor down or slow, database trouble): retried by the next SMS, Gmail sync or cron. */
  | { kind: 'queued' };

export { smsMessageId };

/** When the SMS was received: the phone's timestamp, or now for a missing, bad or future one (phone clock). */
function receivedTime(receivedAt: string | undefined, now: Date): Date {
  if (receivedAt) {
    const d = new Date(receivedAt);
    if (!Number.isNaN(d.getTime()) && d.getTime() <= now.getTime() + 86_400_000) return d;
  }
  return now;
}

/**
 * Runs one filtered SMS through the same extract -> validate -> plan -> apply path as an email.
 * The SMS is written to sms_pending first, so nothing the request does afterwards (a hung extractor,
 * a killed function, a database error) can lose it; it leaves the queue only once processed.
 */
export async function ingestSms(deps: SmsDeps, userId: string, rawText: string, receivedAt?: string): Promise<SmsResult> {
  const { admin, extractor } = deps;
  const clock = deps.clock ?? Date.now;
  const deadline = clock() + (deps.budgetMs ?? SMS_REQUEST_BUDGET_MS);
  const now = deps.now();
  const text = sanitizeText(rawText);
  const at = receivedTime(receivedAt, now);
  const date = toISTDate(at);
  const atIso = at.toISOString();
  const msgId = smsMessageId(text, date);

  if ((await smsCountLastHour(admin, userId, now)) >= SMS_PER_HOUR) return { kind: 'rate_limited' };

  // Saved before anything slow happens. If this throws, the request is a 500 and the phone retries.
  const inserted = await queueSms(admin, userId, msgId, text, date, atIso);

  // Serialise with Gmail sync and other SMS for this user: they all read-then-write the same transactions.
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let claim = await claimIngestLock(admin, userId, now);
  for (let i = 0; claim.state === 'busy' && i < 2 && clock() < deadline; i++) {
    await sleep(1000);
    claim = await claimIngestLock(admin, userId, deps.now());
  }
  if (claim.state === 'busy') return { kind: 'queued' };

  try {
    const core = { admin, extractor, now: deps.now };
    let result: SmsResult = { kind: 'queued' };
    try {
      // Re-count now that we hold the lock: concurrent requests may have filled the hour while we waited.
      // The count includes this message's own queued row.
      if ((await smsCountLastHour(admin, userId, deps.now())) > SMS_PER_HOUR) {
        if (inserted) await unqueueSms(admin, userId, msgId);
        return { kind: 'rate_limited' };
      }
      const left = deadline - clock();
      if (left <= 0) return { kind: 'queued' };
      const r = await processMessage(core, userId, msgId, text, date, { timeoutMs: left, receivedAt: atIso });
      if (r.kind === 'extract_error') return { kind: 'queued' };
      result = r;
      await unqueueSms(admin, userId, msgId).catch((e) => {
        // Harmless: a later drain sees it was processed and deletes it.
        console.error('removing a processed SMS from the queue failed', e);
      });
    } catch (e) {
      // Unexpected failure (database trouble): the SMS is already queued, so it is retried later.
      console.error('processing an SMS failed, it stays queued', e);
      return { kind: 'queued' };
    }
    // Older queued SMS, within what is left of the request's budget.
    const left = deadline - clock();
    if (left > 0) {
      await drainPending(core, userId, { budgetMs: left, clock }).catch((e) => console.error('draining queued SMS failed', e));
    }
    return result;
  } finally {
    await releaseIngestLock(admin, userId, claim.at).catch((e) => console.error('releasing the ingest lock failed', e));
  }
}
