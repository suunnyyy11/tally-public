import type { SupabaseClient } from '@supabase/supabase-js';
import { addDays } from '../money/dates';
import { MAX_PAISE, parseAmountToPaise } from '../money/format';
import { isPriceRise, type SubRow } from '../suggest/rules';
import type { Cycle, DetectedSub } from '../subs/detect';
import { cleanLabel } from '../text';

type Existing = {
  id: string; merchant_key: string; status: 'detected' | 'confirmed' | 'dismissed';
  next_renewal: string | null; renewal_set_by_user: boolean;
  amount_paise: number | string; amount_set_by_user: boolean; last_charged_on: string | null; cycle: Cycle;
};

const CYCLE_DAYS: Record<Cycle, number> = { monthly: 31, yearly: 366 };

/** The user's amount and the detected one differ by more than the price-rise rule (5% and Rs 10), either way. */
function clearlyDifferent(userPaise: number, detectedPaise: number): boolean {
  return isPriceRise(detectedPaise, userPaise) || isPriceRise(userPaise, detectedPaise);
}

/**
 * Service-role. Writes detection results for one user. Idempotent.
 * - New merchants are inserted as `detected`.
 * - `detected` rows are refreshed in full.
 * - `confirmed` rows keep the user's name and amount; only last_charged_on, next_renewal,
 *   previous_amount_paise and trial_ends_on move.
 * - Each update only applies while the status is still the one read, so a concurrent user edit wins.
 * - A renewal date the user set (renewal_set_by_user) is kept until a charge on or after it arrives.
 * - `dismissed` rows are never revived: status stays, and the detection fields are refreshed so an
 *   undo shows current dates.
 */
export async function upsertDetected(admin: SupabaseClient, userId: string, detected: DetectedSub[]): Promise<void> {
  if (detected.length === 0) return;
  const { data, error } = await admin
    .from('subscriptions')
    .select('id, merchant_key, status, next_renewal, renewal_set_by_user, amount_paise, amount_set_by_user, last_charged_on, cycle')
    .eq('user_id', userId)
    .in('merchant_key', detected.map((d) => d.merchantKey));
  if (error) throw error;
  const existing = new Map((data as Existing[]).map((r) => [r.merchant_key, r]));

  const inserts: Record<string, unknown>[] = [];
  for (const d of detected) {
    const dates = {
      last_charged_on: d.lastChargedOn,
      next_renewal: d.nextRenewal,
      previous_amount_paise: d.previousAmountPaise,
      trial_ends_on: d.trialEndsOn,
    };
    const row = existing.get(d.merchantKey);
    if (!row) {
      inserts.push({
        user_id: userId, merchant_key: d.merchantKey, name: d.name, amount_paise: d.amountPaise,
        cycle: d.cycle, status: 'detected', ...dates,
      });
      continue;
    }
    const base = row.status === 'confirmed' ? { ...dates } : { name: d.name, amount_paise: d.amountPaise, cycle: d.cycle, ...dates };
    const patch: Record<string, unknown> = base;
    if (row.renewal_set_by_user) {
      // The user's renewal date stands until a charge lands on or after it (the renewal has happened),
      // or it sits more than 2 cycles past the last charge (a typo must not stick forever).
      const lastCharge = d.lastChargedOn ?? row.last_charged_on;
      const passed = d.lastChargedOn !== null && row.next_renewal !== null && d.lastChargedOn >= row.next_renewal;
      const tooFar =
        lastCharge !== null && row.next_renewal !== null && row.next_renewal > addDays(lastCharge, 2 * CYCLE_DAYS[row.cycle]);
      if (passed || tooFar) patch.renewal_set_by_user = false;
      else delete patch.next_renewal;
    }
    if (row.amount_set_by_user) {
      const userPaise = Number(row.amount_paise);
      const newCharge = d.lastChargedOn !== null && (row.last_charged_on === null || d.lastChargedOn > row.last_charged_on);
      if (newCharge && clearlyDifferent(userPaise, d.amountPaise)) {
        // Real charges have moved on from what the user typed: detection takes over again.
        patch.amount_set_by_user = false;
        patch.amount_paise = d.amountPaise;
        patch.previous_amount_paise = d.previousAmountPaise ?? userPaise;
      } else {
        delete patch.amount_paise;
        delete patch.previous_amount_paise;
      }
    }
    const { error: upErr } = await admin
      .from('subscriptions')
      .update(patch)
      .eq('id', row.id)
      .eq('user_id', userId)
      .eq('status', row.status); // skip if the user changed status since we read it
    if (upErr) throw upErr;
  }

  if (inserts.length > 0) {
    // A concurrent run may have inserted the same merchant; ignore the duplicate rather than fail.
    const { error: insErr } = await admin
      .from('subscriptions')
      .upsert(inserts, { onConflict: 'user_id,merchant_key', ignoreDuplicates: true });
    if (insErr) throw insErr;
  }
}

const COLUMNS = 'id, merchant_key, name, amount_paise, cycle, next_renewal, last_charged_on, previous_amount_paise, trial_ends_on, status';
/** A problem with what the user asked for (bad input, or not their subscription): safe to show as is. */
export class SubscriptionError extends Error {}

const NOT_FOUND = 'Subscription not found. It may have been removed.';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toSubRow(r: any): SubRow {
  return {
    id: r.id,
    merchantKey: r.merchant_key,
    name: r.name,
    amountPaise: Number(r.amount_paise),
    cycle: r.cycle,
    nextRenewal: r.next_renewal,
    lastChargedOn: r.last_charged_on,
    previousAmountPaise: r.previous_amount_paise === null ? null : Number(r.previous_amount_paise),
    trialEndsOn: r.trial_ends_on,
    status: r.status,
  };
}

/** The signed-in user's subscriptions (RLS-scoped client), dismissed ones excluded, by name. */
export async function listSubscriptions(sb: SupabaseClient): Promise<SubRow[]> {
  const { data, error } = await sb.from('subscriptions').select(COLUMNS).neq('status', 'dismissed').order('name');
  if (error) throw error;
  return (data ?? []).map(toSubRow);
}

async function updateOwn(sb: SupabaseClient, id: string, patch: Record<string, unknown>): Promise<void> {
  const { data, error } = await sb.from('subscriptions').update(patch).eq('id', id).neq('status', 'dismissed').select('id');
  if (error) throw error;
  // RLS hides other users' rows, so "not mine" and "not there" look the same: zero rows changed.
  if (!data || data.length === 0) throw new SubscriptionError(NOT_FOUND);
}

export async function confirmSubscription(sb: SupabaseClient, id: string): Promise<void> {
  // Updating an already confirmed row to confirmed is a harmless no-op, so a double tap succeeds.
  await updateOwn(sb, id, { status: 'confirmed' });
}

/** Sets status 'dismissed'. Detection never revives a dismissed sub (see upsertDetected). */
export async function dismissSubscription(sb: SupabaseClient, id: string): Promise<void> {
  const { data, error } = await sb.from('subscriptions').update({ status: 'dismissed' }).eq('id', id).select('id');
  if (error) throw error;
  if (!data || data.length === 0) throw new SubscriptionError(NOT_FOUND);
}

export const MAX_NAME = 40;

export type SubEdit = {
  name?: string;
  /** Paise as a number, or the rupee text a user typed ("799", "49.50"), parsed with parseAmountToPaise. */
  amountPaise?: number | string;
  cycle?: Cycle;
  nextRenewal?: string;
};

function validDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * Edits a live subscription. Everything is validated before anything is written. Editing also
 * confirms a detected sub: otherwise the next detection run would overwrite the user's change.
 */
export async function editSubscription(sb: SupabaseClient, id: string, edit: SubEdit): Promise<void> {
  const patch: Record<string, unknown> = {};
  if (edit.name !== undefined) {
    const name = edit.name.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name) throw new SubscriptionError('Give the subscription a name.');
    if (name.length > MAX_NAME) throw new SubscriptionError(`Keep the name to ${MAX_NAME} characters or fewer.`);
    patch.name = cleanLabel(name);
  }
  if (edit.amountPaise !== undefined) {
    if (typeof edit.amountPaise === 'number') {
      if (!Number.isInteger(edit.amountPaise) || edit.amountPaise <= 0) throw new SubscriptionError('Enter a valid amount, like 250 or 49.50');
      if (edit.amountPaise > MAX_PAISE) throw new SubscriptionError('Amount is too large (max ₹10,00,000)');
      patch.amount_paise = edit.amountPaise;
    } else {
      const p = parseAmountToPaise(edit.amountPaise);
      if (!p.ok) throw new SubscriptionError(p.error);
      patch.amount_paise = p.paise;
    }
    patch.previous_amount_paise = null; // the user's amount is the new baseline for price-rise checks
    patch.amount_set_by_user = true;
  }
  if (edit.cycle !== undefined) {
    if (edit.cycle !== 'monthly' && edit.cycle !== 'yearly') throw new SubscriptionError('Cycle must be monthly or yearly.');
    patch.cycle = edit.cycle;
  }
  if (edit.nextRenewal !== undefined) {
    if (!validDate(edit.nextRenewal)) throw new SubscriptionError('Enter the renewal date as a real date, like 2027-01-05.');
    patch.next_renewal = edit.nextRenewal;
    patch.renewal_set_by_user = true;
  }
  if (Object.keys(patch).length === 0) return;
  patch.status = 'confirmed';
  await updateOwn(sb, id, patch);
}
