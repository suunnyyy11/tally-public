import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { claimIngestLock, releaseIngestLock } from '@/lib/data/gmail';
import { addDays } from '@/lib/money/dates';
import { applyOne, loadIngestContext } from './apply';
import { cleanBody, sanitizeText } from './clean';
import type { Extraction, Extractor } from './extract';
import { upiRef } from './refs';
import type { RawEmail } from './types';

export { upiRef };

export const SMS_SENDER = 'SMS';
export const SMS_PER_HOUR = 60;
export const DRAIN_LIMIT = 20;
/** A neighbouring day's copy of a ref-less SMS is the same message only within this window. */
const MIDNIGHT_WINDOW_MS = 3 * 3_600_000;

/** How long a queued SMS is kept before the daily job drops it (the extractor has had two weeks of retries). */
export const PENDING_KEEP_DAYS = 14;

function normalise(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Stable id for an SMS: its normalised text plus the IST date it was received. */
export function smsMessageId(text: string, date: string): string {
  return `sms:${createHash('sha256').update(`${normalise(text)}|${date}`).digest('hex')}`;
}

/** Rejects after `ms` so a hung request cannot hold the caller past its budget (the request itself is abandoned). */
async function withTimeout<T>(p: Promise<T>, ms: number | undefined): Promise<T> {
  if (ms === undefined) return p;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Extraction timed out')), Math.max(0, ms));
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export type SmsCoreDeps = { admin: SupabaseClient; extractor: Extractor; now: () => Date };

export type MessageResult =
  | { kind: 'logged'; added: number; linked: number; flagged: boolean }
  | { kind: 'ignored'; reason: 'duplicate' | 'no_transaction' | 'unreadable' }
  | { kind: 'extract_error' };

/** SMS rows processed in the last hour plus rows queued in the last hour: what the hourly limit counts. */
export async function smsCountLastHour(admin: SupabaseClient, userId: string, now: Date): Promise<number> {
  const since = new Date(now.getTime() - 3_600_000).toISOString();
  const [done, queued] = await Promise.all([
    admin.from('processed_emails').select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('sender', SMS_SENDER).gte('created_at', since),
    admin.from('sms_pending').select('id', { count: 'exact', head: true }).eq('user_id', userId).gte('created_at', since),
  ]);
  if (done.error) throw done.error;
  if (queued.error) throw queued.error;
  return (done.count ?? 0) + (queued.count ?? 0);
}

/** Saves an SMS to the queue (on conflict do nothing). True when this call added the row. */
export async function queueSms(
  admin: SupabaseClient,
  userId: string,
  msgId: string,
  text: string,
  date: string,
  receivedAt: string | null = null,
): Promise<boolean> {
  const { data, error } = await admin
    .from('sms_pending')
    .upsert({ user_id: userId, msg_id: msgId, text, received_on: date, received_at: receivedAt }, { onConflict: 'user_id,msg_id', ignoreDuplicates: true })
    .select('id');
  if (error) throw error;
  return (data ?? []).length > 0;
}

export async function unqueueSms(admin: SupabaseClient, userId: string, msgId: string): Promise<void> {
  const { error } = await admin.from('sms_pending').delete().eq('user_id', userId).eq('msg_id', msgId);
  if (error) throw error;
}

/** Deletes every user's queued SMS older than 14 days. Returns how many went. Called by the daily cron. */
export async function purgeStalePending(admin: SupabaseClient, now: Date, days = PENDING_KEEP_DAYS): Promise<number> {
  const before = new Date(now.getTime() - days * 86_400_000).toISOString();
  const { data, error } = await admin.from('sms_pending').delete().lt('created_at', before).select('id');
  if (error) throw error;
  return (data ?? []).length;
}

/** True when a transaction with this bank ref already has an SMS linked (the same text forwarded again). */
async function smsAlreadyLinkedForRef(admin: SupabaseClient, userId: string, ref: string): Promise<boolean> {
  const tx = await admin.from('transactions').select('id').eq('user_id', userId).eq('upi_ref', ref).limit(20);
  if (tx.error) throw tx.error;
  const ids = (tx.data ?? []).map((r) => r.id as string);
  if (ids.length === 0) return false;
  const links = await admin
    .from('transaction_emails')
    .select('transaction_id, processed_emails!inner(sender)')
    .eq('user_id', userId)
    .in('transaction_id', ids)
    .eq('processed_emails.sender', SMS_SENDER)
    .limit(1);
  if (links.error) throw links.error;
  return (links.data ?? []).length > 0;
}

/**
 * Extract, validate, plan and apply one SMS. The caller must hold the user's ingest lock.
 * Writes nothing when the extractor throws (extract_error), so the message can be queued and retried.
 */
export async function processMessage(
  deps: SmsCoreDeps,
  userId: string,
  msgId: string,
  text: string,
  date: string,
  opts: { timeoutMs?: number; receivedAt?: string } = {},
): Promise<MessageResult> {
  const { admin, extractor } = deps;
  text = sanitizeText(text);
  const exact = [...new Set([msgId, smsMessageId(text, date)])];
  const seen = await admin.from('processed_emails').select('id').eq('user_id', userId).in('gmail_id', exact).limit(1);
  if (seen.error) throw seen.error;
  if ((seen.data ?? []).length > 0) return { kind: 'ignored', reason: 'duplicate' };

  const ref = upiRef(text);
  // The same text forwarded again across IST midnight gets the neighbouring day's id. Without a bank ref to tell
  // two payments apart, the neighbour counts as this message only if the two were received within 3 hours of
  // each other: identical texts received a day apart are two payments, even when a backlog processes them together.
  // A row without a stored receipt time (written before it was stored) falls back to when it was processed.
  if (!ref) {
    const near = [smsMessageId(text, addDays(date, -1)), smsMessageId(text, addDays(date, 1))];
    const nb = await admin.from('processed_emails').select('received_at, created_at').eq('user_id', userId).in('gmail_id', near);
    if (nb.error) throw nb.error;
    const thisAt = Date.parse(opts.receivedAt ?? deps.now().toISOString());
    const close = (r: { received_at: string | null; created_at: string }) =>
      Math.abs(Date.parse(r.received_at ?? r.created_at) - thisAt) <= MIDNIGHT_WINDOW_MS;
    if ((nb.data ?? []).some(close)) return { kind: 'ignored', reason: 'duplicate' };
  }

  // The same payment forwarded again on another day has another message id but the same bank ref. Only an SMS
  // already linked counts: a bank email carrying the ref is the same payment seen another way, so the SMS links to it.
  if (ref && (await smsAlreadyLinkedForRef(admin, userId, ref))) return { kind: 'ignored', reason: 'duplicate' };

  const email: RawEmail = {
    gmailId: msgId, from: SMS_SENDER, subject: text.trim().slice(0, 60), date, text, html: null,
    ...(opts.receivedAt ? { receivedAt: opts.receivedAt } : {}),
  };
  const body = cleanBody(email);
  const ctx = await loadIngestContext(admin, userId, addDays(date, -180), addDays(date, 180));

  let x: Extraction | null;
  try {
    x = await withTimeout(extractor.extract(email, body, ctx.categoryNames), opts.timeoutMs);
  } catch {
    return { kind: 'extract_error' };
  }
  // An SMS has no merchant order number; the bank ref lives in upi_ref so it can never veto a merge with a receipt.
  if (x) x = { ...x, order_ref: null };

  const outcome = await applyOne(ctx, email, body, x, { upiRef: ref, model: extractor.lastModel?.() ?? null });
  if (outcome.status === 'transaction') return { kind: 'logged', added: outcome.added, linked: outcome.linked, flagged: outcome.flagged };
  return { kind: 'ignored', reason: outcome.status === 'failed' ? 'unreadable' : 'no_transaction' };
}

export type DrainOpts = { budgetMs?: number; clock?: () => number };

/**
 * Processes up to 20 queued SMS for the user, oldest first. Call only while holding the ingest lock.
 * Stops at the first extraction failure (the extractor is probably still down) and leaves that row queued,
 * and stops starting new rows once `budgetMs` has elapsed (default: no limit); an extraction still running
 * when the budget ends is abandoned (its row stays queued).
 */
export async function drainPending(deps: SmsCoreDeps, userId: string, opts: DrainOpts = {}): Promise<number> {
  const clock = opts.clock ?? Date.now;
  const start = clock();
  const { data, error } = await deps.admin
    .from('sms_pending')
    .select('id, msg_id, text, received_on, received_at, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(DRAIN_LIMIT);
  if (error) throw error;
  let done = 0;
  for (const row of data ?? []) {
    const left = opts.budgetMs === undefined ? undefined : opts.budgetMs - (clock() - start);
    if (left !== undefined && left <= 0) break;
    let r: MessageResult;
    try {
      r = await processMessage(deps, userId, row.msg_id as string, row.text as string, row.received_on as string, {
        timeoutMs: left,
        receivedAt: (row.received_at ?? row.created_at) as string,
      });
    } catch (e) {
      console.error('processing a queued SMS failed', e);
      break;
    }
    if (r.kind === 'extract_error') break;
    const del = await deps.admin.from('sms_pending').delete().eq('id', row.id).eq('user_id', userId);
    if (del.error) {
      console.error('removing a queued SMS failed', del.error);
      break;
    }
    done++;
  }
  return done;
}

/**
 * Drains every user's queue (SMS-only users have no Gmail sync to do it). Takes each user's ingest lock and
 * skips users who are busy. Stops starting new users once the budget is used. Called by the cron.
 */
export async function drainAllPending(
  admin: SupabaseClient,
  deps: { extractor: Extractor | (() => Extractor); now: () => Date },
  opts: { budgetMs: number; clock?: () => number },
): Promise<{ users: number; processed: number }> {
  const clock = opts.clock ?? Date.now;
  const start = clock();
  const { data, error } = await admin.from('sms_pending').select('user_id').order('created_at', { ascending: true }).limit(1000);
  if (error) throw error;
  const userIds = [...new Set((data ?? []).map((r) => r.user_id as string))];
  if (userIds.length === 0) return { users: 0, processed: 0 };
  const extractor = typeof deps.extractor === 'function' ? deps.extractor() : deps.extractor;
  let users = 0;
  let processed = 0;
  for (const userId of userIds) {
    const left = opts.budgetMs - (clock() - start);
    if (left <= 0) break;
    const claim = await claimIngestLock(admin, userId, deps.now());
    if (claim.state === 'busy') continue;
    try {
      processed += await drainPending({ admin, extractor, now: deps.now }, userId, { budgetMs: left, clock });
      users++;
    } catch (e) {
      console.error('draining a user queue failed', e);
    } finally {
      await releaseIngestLock(admin, userId, claim.at).catch((e) => console.error('releasing the ingest lock failed', e));
    }
  }
  return { users, processed };
}
