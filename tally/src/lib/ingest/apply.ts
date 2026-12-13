import type { SupabaseClient } from '@supabase/supabase-js';
import { merchantKey } from '@/lib/merchant';
import type { Category, Tx } from '@/lib/money/types';
import { sanitizeText } from './clean';
import { validateExtraction, type Validated } from './extract';
import { planIngest, REASON, type IngestAction, type NewTxRow } from './plan';
import { normaliseRefs } from './refs';
import type { Extraction, RawEmail } from './types';

const TX_KINDS = new Set(['debit', 'credit', 'receipt', 'invoice', 'subscription_renewal', 'transfer', 'refund', 'cashback', 'cash_withdrawal']);
const SPEND_EMAIL_KINDS = new Set(['debit', 'receipt', 'invoice', 'subscription_renewal']);

export const TX_COLUMNS =
  'id, occurred_on, amount_paise, counted_paise, kind, status, merchant, category_id, source, needs_check, note, refund_of, order_ref, upi_ref, has_alert, has_receipt';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toTx(r: any): Tx {
  return {
    id: r.id,
    date: r.occurred_on,
    amountPaise: Number(r.amount_paise),
    countedPaise: Number(r.counted_paise ?? 0),
    kind: r.kind,
    status: r.status,
    merchant: r.merchant ?? '',
    categoryId: r.category_id,
    source: r.source,
    needsCheck: r.needs_check,
    note: r.note,
    refundOf: r.refund_of ?? null,
    orderRef: r.order_ref ?? null,
    upiRef: r.upi_ref ?? null,
    hasAlert: r.has_alert ?? true,
    hasReceipt: r.has_receipt ?? false,
  };
}

function rowToTx(id: string, r: NewTxRow): Tx {
  return {
    id,
    date: r.occurred_on,
    amountPaise: r.amount_paise,
    countedPaise: r.counted_paise,
    kind: r.kind,
    status: r.status,
    merchant: r.merchant,
    categoryId: r.category_id,
    source: r.source,
    needsCheck: r.needs_check,
    note: null,
    refundOf: r.refund_of,
    orderRef: r.order_ref,
    upiRef: r.upi_ref ?? null,
    hasAlert: r.has_alert ?? true,
    hasReceipt: r.has_receipt ?? false,
  };
}

function isBlankMerchant(m: string): boolean {
  const t = m.trim().toLowerCase();
  return t === '' || t === 'unknown';
}

/** "HDFC Bank <alerts@hdfcbank.net>" -> "alerts@hdfcbank.net" */
export function senderAddress(from: string): string {
  const m = /<([^>]+)>/.exec(from);
  return (m ? m[1] : from).trim().toLowerCase();
}

/**
 * Links an email to a transaction. Both must belong to `userId`; checked here because the
 * service-role client bypasses RLS.
 */
export async function linkTransactionEmail(
  admin: SupabaseClient,
  userId: string,
  transactionId: string,
  emailId: string,
): Promise<void> {
  const [tx, em] = await Promise.all([
    admin.from('transactions').select('id').eq('id', transactionId).eq('user_id', userId).maybeSingle(),
    admin.from('processed_emails').select('id').eq('id', emailId).eq('user_id', userId).maybeSingle(),
  ]);
  if (tx.error) throw tx.error;
  if (em.error) throw em.error;
  if (!tx.data || !em.data) throw new Error('Refusing to link: transaction or email does not belong to this user');
  const { error } = await admin
    .from('transaction_emails')
    .insert({ user_id: userId, transaction_id: transactionId, email_id: emailId });
  if (error) throw error;
}

/** Every string the model returned, made safe to store (NUL, lone surrogates). */
function sanitizeExtraction(x: Extraction): Extraction {
  const out = { ...x } as Record<string, unknown>;
  for (const [k, val] of Object.entries(out)) if (typeof val === 'string') out[k] = sanitizeText(val);
  return out as Extraction;
}

type Undo = () => Promise<void>;
export type Outcome = { status: 'transaction' | 'skipped' | 'failed' | 'hint'; hint?: unknown; added: number; linked: number; flagged: boolean };

/** Applies one email's action. On any failure, undoes this email's writes (best effort) and rethrows. */
async function applyEmail(
  deps: { admin: SupabaseClient; userId: string; model: string | null },
  email: RawEmail,
  body: string,
  outcome: Outcome,
  action: IngestAction | null,
  existing: Tx[],
  replan: (without: string[]) => IngestAction,
  spendEmail: boolean,
): Promise<void> {
  const { admin, userId } = deps;
  const undo: Undo[] = [];
  const memory: (() => void)[] = [];

  const insertTx = async (row: NewTxRow): Promise<string> => {
    const { data, error } = await admin
      .from('transactions')
      .insert({ ...row, user_id: userId })
      .select('id')
      .single();
    if (error) throw error;
    const id = data.id as string;
    undo.push(async () => {
      await admin.from('transactions').delete().eq('id', id).eq('user_id', userId);
    });
    memory.push(() => existing.push(rowToTx(id, row)));
    return id;
  };

  const updateTx = async (id: string, patch: Record<string, unknown>, prior: Record<string, unknown>) => {
    const { data, error } = await admin
      .from('transactions')
      .update(patch)
      .eq('id', id)
      .eq('user_id', userId)
      .select('id');
    if (error) throw error;
    if (!data || data.length === 0) throw new Error('Transaction to update was not found');
    undo.push(async () => {
      // Compare-and-set: restore only while the row still holds what this run wrote, so a user edit that
      // landed in between (marked as a transfer, a category change) is never reverted.
      let q = admin.from('transactions').update(prior).eq('id', id).eq('user_id', userId);
      for (const [col, val] of Object.entries(patch)) q = val === null ? q.is(col, null) : q.eq(col, val);
      await q;
    });
  };

  const patchMemory = (id: string, f: (t: Tx) => void) =>
    memory.push(() => {
      const t = existing.find((x) => x.id === id);
      if (t) f(t);
    });

  try {
    // Transaction writes first, so a failure never leaves an email marked processed with no effect.
    let txId: string | null = null;
    if (action?.type === 'link' && spendEmail) {
      // Two alerts from the same sender address are two purchases, not one seen twice:
      // never link to a target that already has an email from this sender. The exception is a link made by the
      // same order or UPI reference: a shop's "placed", "packed" and "delivered" emails are one purchase.
      const blocked: string[] = [];
      while (action?.type === 'link' && !action.exact && !action.crossRole && (await sameSenderLinked(admin, userId, action.txId, email.from))) {
        blocked.push(action.txId);
        const next = replan(blocked);
        action =
          next.type === 'insert'
            ? {
                type: 'insert',
                row: {
                  ...next.row,
                  needs_check: true,
                  check_reason: [next.row.needs_check ? next.row.check_reason : null, REASON.sameSender].filter(Boolean).join('; '),
                },
              }
            : next;
      }
    }
    const act = action;
    if (act) {
      switch (act.type) {
        case 'skip':
        case 'hint':
          break;
        case 'insert': {
          txId = await insertTx(act.row);
          outcome.added++;
          outcome.flagged = act.row.needs_check;
          break;
        }
        case 'link': {
          const target = existing.find((t) => t.id === act.txId);
          if (!target) throw new Error('Link target not found among loaded transactions');
          txId = act.txId;
          const patch: Record<string, unknown> = {};
          const prior: Record<string, unknown> = {};
          if (act.mergeMerchant && isBlankMerchant(target.merchant)) {
            patch.merchant = act.mergeMerchant;
            patch.merchant_key = merchantKey(act.mergeMerchant);
            prior.merchant = target.merchant;
            prior.merchant_key = merchantKey(target.merchant);
          }
          if (act.orderRef && !target.orderRef) {
            patch.order_ref = act.orderRef;
            prior.order_ref = null;
          }
          if (act.upiRef && !target.upiRef) {
            patch.upi_ref = act.upiRef;
            prior.upi_ref = null;
          }
          // Spends: record which halves (bank alert, shop receipt) now back the row.
          if (act.role === 'alert' && target.hasAlert === false) {
            patch.has_alert = true;
            prior.has_alert = false;
          }
          if (act.role === 'receipt' && !target.hasReceipt) {
            patch.has_receipt = true;
            prior.has_receipt = false;
          }
          // The bank's figure is the money that moved: it replaces a receipt's (rounding can differ by up to ₹1).
          if (act.confirm && target.hasAlert === false) {
            if (act.confirm.amountPaise !== target.amountPaise) {
              patch.amount_paise = act.confirm.amountPaise;
              prior.amount_paise = target.amountPaise;
              if (target.status === 'active' && target.countedPaise === target.amountPaise) {
                patch.counted_paise = act.confirm.amountPaise;
                prior.counted_paise = target.countedPaise;
              }
            }
            if (act.confirm.paymentMethod) {
              patch.payment_method = act.confirm.paymentMethod;
              prior.payment_method = null;
            }
          }
          // The shop's own name beats the bank's raw descriptor ("APPLESERVICES", "UPI-ZOMATO").
          if (act.receipt?.merchant && act.receipt.merchant !== target.merchant) {
            patch.merchant = act.receipt.merchant;
            patch.merchant_key = merchantKey(act.receipt.merchant);
            prior.merchant = target.merchant;
            prior.merchant_key = merchantKey(target.merchant);
          }
          if (act.receipt?.categoryId && act.receipt.categoryId !== target.categoryId) {
            patch.category_id = act.receipt.categoryId;
            prior.category_id = target.categoryId;
          }
          if (act.needsCheck && !target.needsCheck) {
            patch.needs_check = true;
            prior.needs_check = false;
            patch.check_reason = act.checkReason ?? 'Not sure';
            prior.check_reason = null;
          }
          if (Object.keys(patch).length > 0) {
            await updateTx(target.id, patch, prior);
            patchMemory(target.id, (t) => {
              if (patch.merchant) t.merchant = patch.merchant as string;
              if (patch.order_ref) t.orderRef = patch.order_ref as string;
              if (patch.upi_ref) t.upiRef = patch.upi_ref as string;
              if (patch.needs_check) t.needsCheck = true;
              if (patch.has_alert) t.hasAlert = true;
              if (patch.has_receipt) t.hasReceipt = true;
              if (patch.amount_paise !== undefined) t.amountPaise = patch.amount_paise as number;
              if (patch.counted_paise !== undefined) t.countedPaise = patch.counted_paise as number;
              if (patch.category_id) t.categoryId = patch.category_id as string;
            });
          }
          outcome.linked++;
          outcome.flagged = patch.needs_check === true; // only flags newly set this run
          break;
        }
        case 'refund': {
          txId = await insertTx(act.insert);
          outcome.added++;
          outcome.flagged = act.insert.needs_check;
          if (act.update) {
            const u = act.update;
            const original = existing.find((t) => t.id === u.id);
            if (!original) throw new Error('Refund target not found among loaded transactions');
            const patch: Record<string, unknown> = {};
            const prior: Record<string, unknown> = {};
            if (u.status) {
              patch.status = u.status;
              prior.status = original.status;
            }
            if (u.counted_paise !== undefined) {
              patch.counted_paise = u.counted_paise;
              prior.counted_paise = original.countedPaise;
            }
            await updateTx(u.id, patch, prior);
            patchMemory(u.id, (t) => {
              if (u.status) t.status = u.status;
              if (u.counted_paise !== undefined) t.countedPaise = u.counted_paise;
            });
          }
          break;
        }
      }
    }

    const { data: pe, error: peErr } = await admin
      .from('processed_emails')
      .insert({
        user_id: userId,
        gmail_id: email.gmailId,
        sender: sanitizeText(email.from),
        subject: sanitizeText(email.subject),
        received_on: email.date,
        received_at: email.receivedAt ?? null,
        // No part of the email's text is kept: only the fields read from it.
        excerpt: null,
        status: outcome.status,
        hint: outcome.hint ?? null,
        model: deps.model,
      })
      .select('id')
      .single();
    if (peErr) throw peErr;
    undo.push(async () => {
      await admin.from('processed_emails').delete().eq('id', pe.id).eq('user_id', userId);
    });

    if (txId) await linkTransactionEmail(admin, userId, txId, pe.id as string);
  } catch (e) {
    for (const u of undo.reverse()) {
      try {
        await u();
      } catch {
        // Known gap (no RPC/transaction per the brief): if an undo itself fails, a refund/tx row
        // or an updated original can be left behind. The retry's dedup usually re-links an orphaned
        // spend row, but an orphaned refund row (or a changed original) is not repaired.
      }
    }
    throw e;
  }
  for (const m of memory) m();
}

export type IngestContext = {
  admin: SupabaseClient;
  userId: string;
  categories: Category[];
  categoryNames: string[];
  rules: Map<string, string>;
  /** Merchant keys the user marked as their own accounts. */
  ownAccounts?: Set<string>;
  /** The user's transactions in the window; mutated as rows are applied. */
  existing: Tx[];
};

/** Loads the categories, merchant rules and existing transactions (by occurred_on) the planner needs. */
export async function loadIngestContext(
  admin: SupabaseClient,
  userId: string,
  fromDate: string,
  toDate: string,
): Promise<IngestContext> {
  const [catRes, ruleRes, txRes, ownRes] = await Promise.all([
    admin.from('categories').select('id, name, kind, sort, is_system').eq('user_id', userId).order('sort'),
    admin.from('merchant_rules').select('merchant_key, category_id').eq('user_id', userId),
    admin
      .from('transactions')
      .select(TX_COLUMNS)
      .eq('user_id', userId)
      .gte('occurred_on', fromDate)
      .lte('occurred_on', toDate),
    admin.from('own_accounts').select('merchant_key').eq('user_id', userId),
  ]);
  if (ownRes.error) throw ownRes.error;
  if (catRes.error) throw catRes.error;
  if (ruleRes.error) throw ruleRes.error;
  if (txRes.error) throw txRes.error;
  const categories: Category[] = (catRes.data ?? []).map((r) => ({
    id: r.id, name: r.name, kind: r.kind, sort: r.sort, isSystem: r.is_system,
  }));
  return {
    admin,
    userId,
    categories,
    categoryNames: categories.map((c) => c.name),
    rules: new Map<string, string>((ruleRes.data ?? []).map((r) => [r.merchant_key as string, r.category_id as string])),
    ownAccounts: new Set<string>((ownRes.data ?? []).map((r) => r.merchant_key as string)),
    existing: (txRes.data ?? []).map(toTx),
  };
}

/**
 * Validates, plans and applies one message (email or SMS) that has already been extracted.
 * Writes the processed_emails row (status transaction/skipped/failed/hint) and the transaction
 * effects together; on a database failure it undoes its writes and throws so the caller can retry.
 */
export async function applyOne(
  ctx: IngestContext,
  email: RawEmail,
  body: string,
  x: Extraction | null,
  opts: { upiRef?: string | null; model?: string | null } = {},
): Promise<Outcome> {
  const { categories, categoryNames, rules, existing } = ctx;
  const outcome: Outcome = { status: 'skipped', added: 0, linked: 0, flagged: false };
  let action: IngestAction | null = null;
  let replan: (without: string[]) => IngestAction = () => ({ type: 'skip' });
  let kind: string | null = null;

  let upiRef: string | null = opts.upiRef ?? null;
  if (x) x = sanitizeExtraction(x);
  if (x) {
    // Bank/UPI references never travel as order refs (they would veto the merge with a merchant receipt).
    const refs = normaliseRefs(x, `${email.subject}\n${body}`, upiRef, email.from);
    x = refs.x;
    upiRef = refs.upiRef;
  }

  if (!x) {
    outcome.status = 'failed';
  } else {
    kind = x.kind;
    let v: (Validated & { ok: true }) | undefined;
    let invalid = false;
    if (x.is_money_event && TX_KINDS.has(x.kind)) {
      const res = validateExtraction(x, email, categoryNames);
      if (res.ok) v = res;
      else invalid = true;
    }
    if (invalid) {
      outcome.status = 'failed';
    } else {
      try {
        const ruleCategoryId = v ? rules.get(merchantKey(v.merchant)) ?? null : null;
        const ownAccount = v ? (ctx.ownAccounts?.has(merchantKey(v.merchant)) ?? false) : false;
        const plan = (ex: Tx[]) => planIngest({ x: x!, v, email, existing: ex, ruleCategoryId, categories, upiRef, ownAccount });
        action = plan(existing);
        replan = (without) => plan(existing.filter((t) => !without.includes(t.id)));
        outcome.status = action.type === 'skip' ? 'skipped' : action.type === 'hint' ? 'hint' : 'transaction';
        if (action.type === 'hint') outcome.hint = action.hint;
      } catch {
        // Deterministic planner failure (e.g. a missing system category): fail the email.
        action = null;
        outcome.status = 'failed';
      }
    }
  }

  await applyEmail({ ...ctx, model: opts.model ?? null }, email, body, outcome, action, existing, replan, kind !== null && SPEND_EMAIL_KINDS.has(kind));
  return outcome;
}

async function sameSenderLinked(admin: SupabaseClient, userId: string, txId: string, from: string): Promise<boolean> {
  const { data, error } = await admin
    .from('transaction_emails')
    .select('processed_emails(sender)')
    .eq('user_id', userId)
    .eq('transaction_id', txId);
  if (error) throw error;
  const me = senderAddress(from);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).some((r: any) => {
    const pe = Array.isArray(r.processed_emails) ? r.processed_emails[0] : r.processed_emails;
    return pe?.sender && senderAddress(pe.sender) === me;
  });
}
