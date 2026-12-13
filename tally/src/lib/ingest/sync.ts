import type { SupabaseClient } from '@supabase/supabase-js';
import { claimSyncLock, markSynced, releaseSyncLock, setGmailStatus } from '@/lib/data/gmail';
import { addDays, toISTDate } from '@/lib/money/dates';
import { cleanBody, sanitizeEmail } from './clean';
import type { Extractor } from './extract';
import { GmailAuthError, GmailConfigError, GmailTransientError, MAX_LIST_IDS, type GmailSource } from './gmail';
import { applyOne, loadIngestContext, type Outcome } from './apply';
import { drainPending } from './pending';
import { startGate } from './pace';
import { gmailQuery } from './query';
import { firstSyncFrom } from './read-from';
import { pairTransfers } from './pair';
import { parseEmail } from './parsers';
import { readAlert } from './alerts';
import type { Extraction, RawEmail } from './types';

// Kept here so existing importers (tests, scripts) are unaffected by the split into apply.ts.
export { applyOne, linkTransactionEmail, loadIngestContext, senderAddress } from './apply';
export type { IngestContext, Outcome } from './apply';

export type SyncDeps = {
  admin: SupabaseClient;
  userId: string;
  gmail: GmailSource;
  extractor: Extractor;
  /** IST date, YYYY-MM-DD */
  today: string;
  nowIso: string;
  /** How long the post-sync drain of queued SMS may run. Default 30 s (never past the deadline). */
  drainBudgetMs?: number;
  /**
   * Time budget for the whole run in ms (default: none). Checked before each batch of emails: the run stops cleanly and
   * keeps the sync point before the emails it did not reach, so the next run continues from there.
   */
  deadlineMs?: number;
  /** Millisecond clock for the deadline; defaults to Date.now. */
  clock?: () => number;
  /** The most ids `gmail.listIds` returns (default 5000). A full list means older mail was cut off. */
  listCap?: number;
  /**
   * How many emails are fetched and read by the AI at once (default 1). Results are still saved one at a time, in
   * mailbox order. Use more than 1 only with an extractor whose lastModel() does not depend on which call ran last.
   */
  lanes?: number;
  /** Least time between the starts of two AI calls, to stay under the provider's rate limit (default 0). */
  minGapMs?: number;
};

/** The earliest date an email can be said to belong to: its header date or when Gmail received it. */
const holdDate = (e: RawEmail): string => (e.internalDate && e.internalDate < e.date ? e.internalDate : e.date);

/** "More emails than one run can read" is not an error, but the caller shows it. */
export const MORE_TO_READ = 'More emails to read; they continue on the next sync.';

/** Postgres rejected the text itself (NUL, invalid Unicode): retrying the same email cannot help. */
const DETERMINISTIC_PG = new Set(['22P05', '22021']);
const isDeterministicDbError = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && DETERMINISTIC_PG.has((e as { code?: string }).code ?? '');

export type SyncResult = {
  status: 'ok' | 'expired' | 'busy';
  processed: number;
  added: number;
  linked: number;
  flagged: number;
  /** Of the emails read: how many a fixed pattern read, and how many needed the AI. */
  byParser?: number;
  byAi?: number;
  /** Set when the run stopped early or skipped an email; those emails retry next run. */
  error?: string;
};

const OVERLAP_DAYS = 2;
const EXISTING_WINDOW_DAYS = 180;
/** Runs one sync under the per-user lock; a second concurrent call for the same user returns status 'busy'. */
export async function syncUser(deps: SyncDeps): Promise<SyncResult> {
  const claim = await claimSyncLock(deps.admin, deps.userId);
  if (claim.state === 'none') throw new Error('No Gmail connection for this user');
  if (claim.state === 'busy') return { status: 'busy', processed: 0, added: 0, linked: 0, flagged: 0 };
  const clock = deps.clock ?? Date.now;
  const start = clock();
  const startedAt = new Date().toISOString();
  let logged: SyncResult | null = null;
  let failure: string | null = null;
  try {
    const result = await runSync(deps, start);
    logged = result;
    // Queued SMS (lock was busy or the extractor was down) are retried while we still hold the lock.
    const left = deps.deadlineMs === undefined ? Infinity : deps.deadlineMs - (clock() - start);
    await drainPending({ admin: deps.admin, extractor: deps.extractor, now: () => new Date() }, deps.userId, {
      budgetMs: Math.max(0, Math.min(deps.drainBudgetMs ?? 30_000, left)),
      clock,
    }).catch((e) =>
      console.error('draining pending SMS failed', e),
    );
    // Money that left one account and arrived in another: both halves stop counting. Looks back 13 months so
    // an alert read late (an older month, a delayed SMS) still finds its partner.
    if (result.status === 'ok') {
      await pairTransfers(deps.admin, deps.userId, addDays(deps.today, -400)).catch((e) =>
        console.error('pairing transfers failed', e),
      );
    }
    return result;
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    // One line per run, for "which emails needed the AI" and "what went wrong". Never fails the sync.
    const { error: logErr } = await deps.admin.from('sync_runs').insert({
      user_id: deps.userId,
      started_at: startedAt,
      status: logged ? logged.status : 'failed',
      emails_read: logged?.processed ?? 0,
      by_parser: logged?.byParser ?? 0,
      by_ai: logged?.byAi ?? 0,
      added: logged?.added ?? 0,
      linked: logged?.linked ?? 0,
      flagged: logged?.flagged ?? 0,
      error: (logged?.error ?? failure)?.slice(0, 1000) ?? null,
    });
    if (logErr) console.error('logging the sync run failed', logErr.message);
    await releaseSyncLock(deps.admin, deps.userId, claim.at).catch((e) => console.error('releasing the sync lock failed', e));
  }
}

async function runSync(deps: SyncDeps, start: number): Promise<SyncResult> {
  const { admin, userId, gmail, extractor, today, nowIso } = deps;
  const clock = deps.clock ?? Date.now;
  const outOfTime = () => deps.deadlineMs !== undefined && clock() - start >= deps.deadlineMs;
  const result: SyncResult = { status: 'ok', processed: 0, added: 0, linked: 0, flagged: 0, byParser: 0, byAi: 0 };

  const conn = await admin
    .from('gmail_connections')
    .select('last_synced_at, read_from, backfill_from')
    .eq('user_id', userId)
    .maybeSingle();
  if (conn.error) throw conn.error;
  if (!conn.data) throw new Error('No Gmail connection for this user');
  const last = conn.data.last_synced_at as string | null;
  let readFrom = conn.data.read_from as string | null;
  /** An older month the user asked for that is not fully read yet: list from there too. */
  const backfill = conn.data.backfill_from as string | null;
  if (!readFrom) {
    // A first sync (or a connection made before read_from existed) starts on the 1st of last month.
    readFrom = last ? addDays(toISTDate(new Date(last)), -OVERLAP_DAYS) : firstSyncFrom(today);
    const { error } = await admin.from('gmail_connections').update({ read_from: readFrom }).eq('user_id', userId);
    if (error) throw error;
  }
  const fromLast = last ? addDays(toISTDate(new Date(last)), -OVERLAP_DAYS) : readFrom;
  const after = backfill && backfill < fromLast ? backfill : fromLast;

  const expire = async (): Promise<SyncResult> => {
    await setGmailStatus(admin, userId, 'expired');
    return { ...result, status: 'expired' };
  };

  let pending: string[];
  /** The list was cut at the cap: mail older than the listed ids may be unread. */
  let capped = false;
  try {
    const ids = await gmail.listIds(gmailQuery(after));
    capped = ids.length >= (deps.listCap ?? MAX_LIST_IDS);
    const done = new Set<string>();
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await admin
        .from('processed_emails')
        .select('gmail_id')
        .eq('user_id', userId)
        .in('gmail_id', ids.slice(i, i + 100));
      if (error) throw error;
      for (const r of data ?? []) done.add(r.gmail_id as string);
    }
    // Gmail lists newest first; process oldest first so purchases precede their refunds.
    pending = ids.filter((id) => !done.has(id)).reverse();
  } catch (e) {
    if (e instanceof GmailAuthError) return expire();
    // Gmail is down or throttling: stop without touching the sync point.
    if (e instanceof GmailTransientError) return { ...result, error: e.message };
    throw e;
  }

  const ctx = await loadIngestContext(admin, userId, addDays(after, -EXISTING_WINDOW_DAYS), addDays(today, EXISTING_WINDOW_DAYS));
  const { categoryNames } = ctx;

  const errors: string[] = [];
  // Transient failures leave an email unprocessed; the sync point must not move past them.
  const transientDates: string[] = [];
  let transientUnknownDate = false;
  /** Set when the deadline stopped the run with emails left. */
  let stoppedEarly = false;
  /** Hold date (see holdDate) of the last email fetched; emails not reached are listed after it. */
  let lastFetchedDate: string | null = null;
  /** Earliest hold date of any email fetched this run. */
  let oldestFetchedDate: string | null = null;

  const finish = async (): Promise<SyncResult> => {
    if (errors.length === 0 && !stoppedEarly && !capped) {
      await markSynced(admin, userId, nowIso);
      if (backfill) {
        // Every email since the asked-for month was read. Clear it only if the user has not asked for an
        // even older month since this run started.
        const { error } = await admin
          .from('gmail_connections')
          .update({ backfill_from: null })
          .eq('user_id', userId)
          .eq('backfill_from', backfill);
        if (error) throw error;
      }
      return result;
    }
    // Never move the sync point past an email that was not processed.
    const holdAt = [...transientDates];
    let unknown = transientUnknownDate;
    if (stoppedEarly) {
      if (lastFetchedDate) holdAt.push(lastFetchedDate);
      else unknown = true; // nothing fetched this run: leave the sync point where it is
    }
    if (capped) {
      if (oldestFetchedDate) holdAt.push(oldestFetchedDate);
      else unknown = true;
    }
    if (!unknown && holdAt.length > 0) {
      const oldest = holdAt.reduce((m, d) => (d < m ? d : m));
      const point = new Date(`${oldest}T00:00:00+05:30`).toISOString();
      await markSynced(admin, userId, point < nowIso ? point : nowIso);
    }
    const messages = stoppedEarly || capped ? [...errors, MORE_TO_READ] : errors;
    return { ...result, error: messages.join('; ') };
  };

  /** Deterministic failure: record it so it is never retried and never blocks the sync point. */
  const recordFailed = async (id: string, email: RawEmail | null): Promise<boolean> => {
    const { error } = await admin.from('processed_emails').insert({
      user_id: userId,
      gmail_id: id,
      sender: email?.from ?? null,
      subject: email?.subject ?? null,
      received_on: email?.date ?? null,
      excerpt: null,
      status: 'failed',
    });
    if (error) {
      errors.push(`Could not record failed email ${id}: ${error.message}`);
      if (email) transientDates.push(holdDate(email));
      else transientUnknownDate = true;
      return false;
    }
    result.processed++;
    return true;
  };

  // Up to `lanes` emails are fetched and read by the AI at once (their starts spaced by the gate, to stay under
  // the provider's rate limit); the results are then handled one at a time in mailbox order, exactly as a
  // one-by-one run would, so purchases still precede their refunds. A batch is cut short at the first email
  // that stops the run: the emails after it were read but are not recorded, so the next run reads them again.
  const lanes = Math.max(1, Math.floor(deps.lanes ?? 1));
  const gate = startGate(deps.minGapMs ?? 0);
  type Read =
    | { id: string; type: 'ok'; email: RawEmail; body: string; x: Extraction | null; model: string | null }
    | { id: string; type: 'getFailed'; error: unknown }
    | { id: string; type: 'extractFailed'; email: RawEmail; error: unknown };
  const readOne = async (id: string): Promise<Read> => {
    let email: RawEmail;
    try {
      email = sanitizeEmail(await gmail.get(id));
    } catch (error) {
      return { id, type: 'getFailed', error };
    }
    const body = cleanBody(email);
    // A known bank or shop layout is read by its fixed pattern: exact, and no AI call. processed_emails.model
    // records "parser:<id>" for these and the AI model's name for the rest, so the fallbacks can be listed.
    const parsed = parseEmail(email, body, categoryNames);
    if (parsed) return { id, type: 'ok', email, body, x: parsed.x, model: `parser:${parsed.parser}` };
    try {
      await gate();
      const x = await extractor.extract(email, body, categoryNames);
      // Read right after this call. With lanes > 1 only a fixed-model extractor is used (see runtime), so an
      // overlapping call cannot change the answer.
      return { id, type: 'ok', email, body, x, model: extractor.lastModel?.() ?? null };
    } catch (error) {
      return { id, type: 'extractFailed', email, error };
    }
  };

  for (let at = 0; at < pending.length; at += lanes) {
    if (outOfTime()) {
      stoppedEarly = true;
      break;
    }
    const batch = await Promise.all(pending.slice(at, at + lanes).map(readOne));
    for (const read of batch) {
      const id = read.id;
      if (read.type === 'getFailed') {
        const e = read.error;
        if (e instanceof GmailAuthError) return expire();
        // Our OAuth client is misconfigured: not this email's fault, and not the user's expiry.
        if (e instanceof GmailConfigError) throw e;
        if (e instanceof GmailTransientError) {
          // The email's date is unknown, so the sync point stays put; stop rather than hammer a failing API.
          errors.push(e.message);
          return { ...result, error: errors.join('; ') };
        }
        // Anything else (e.g. an unparseable message) is deterministic: retrying cannot help.
        await recordFailed(id, null);
        continue;
      }
      const { email } = read;
      if (read.type === 'extractFailed') {
        // API trouble: stop here without recording this email so it is retried next run.
        errors.push((read.error as Error).message);
        transientDates.push(holdDate(email));
        return finish();
      }
      const { body, x, model } = read;
      lastFetchedDate = holdDate(email);

      // A warning (failed payment, bill due, card over limit) is kept for the heads-up box; never blocks the sync.
      const alert = readAlert(email, body);
      if (alert) {
        const { error } = await admin.from('mail_alerts').upsert(
          {
            user_id: userId, gmail_id: id, kind: alert.kind, title: alert.title, source: alert.source,
            amount_paise: alert.amountPaise, due_on: alert.dueOn, received_on: email.date,
          },
          { onConflict: 'user_id,gmail_id', ignoreDuplicates: true },
        );
        if (error) console.error('saving a heads-up failed', error.message);
      }
      if (oldestFetchedDate === null || lastFetchedDate < oldestFetchedDate) oldestFetchedDate = lastFetchedDate;

      let outcome: Outcome;
      try {
        outcome = await applyOne(ctx, email, body, x, { model });
      } catch (e) {
        // Postgres rejected the text itself: deterministic, so record it failed and move on.
        if (isDeterministicDbError(e)) {
          await recordFailed(id, email);
          continue;
        }
        // Database write failure: transient. applyEmail undid its writes; retry next run.
        errors.push(`Could not save email ${id}: ${(e as Error).message}`);
        transientDates.push(holdDate(email));
        continue;
      }
      result.processed++;
      if (model?.startsWith('parser:')) result.byParser!++;
      else if (x) result.byAi!++;
      result.added += outcome.added;
      result.linked += outcome.linked;
      if (outcome.flagged) result.flagged++;
    }
  }

  return finish();
}
