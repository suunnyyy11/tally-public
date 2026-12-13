import { merchantKey, merchantKeysMatch, tidyMerchant } from '@/lib/merchant';

export { merchantKeysMatch };
import type { Category, Tx } from '@/lib/money/types';
import type { Validated } from './extract';
import type { Extraction, RawEmail } from './types';

export type NewTxRow = {
  occurred_on: string;
  amount_paise: number;
  counted_paise: number;
  kind: 'spend' | 'income' | 'transfer' | 'refund' | 'cashback' | 'cash_out';
  status: 'active' | 'refunded';
  merchant: string;
  merchant_key: string;
  category_id: string;
  source: 'email';
  needs_check: boolean;
  order_ref: string | null;
  /** Bank/UPI reference (from an SMS, or moved out of a bank alert's order_ref). Omitted when unknown. */
  upi_ref?: string | null;
  refund_of: string | null;
  confidence: 'high' | 'medium' | 'low';
  /** Set on a spend or income turned into a transfer by the user's "own account" rule. */
  transfer_side?: 'out' | 'in';
  /** Why needs_check is set, in plain words (several joined with "; "). */
  check_reason?: string | null;
  /** How it was paid, as the email says ("HDFC credit card ••1234"). Omitted when unknown. */
  payment_method?: string;
  /** Spends only: a bank/card alert backs it. False = a receipt alone (Unconfirmed). */
  has_alert?: boolean;
  /** Spends only: a shop's receipt is linked. */
  has_receipt?: boolean;
};

export type IngestAction =
  | { type: 'skip' }
  | {
      type: 'hint';
      hint: {
        merchantKey: string;
        merchant: string;
        amountPaise: number;
        cycle: 'monthly' | 'yearly' | 'none';
        nextRenewal: string | null;
        trialEnds: string | null;
      };
    }
  | { type: 'insert'; row: NewTxRow }
  /** Dedup hit: attach this email to an existing transaction. */
  /** exact: the same order or UPI reference names the target, so it is this purchase whoever sent the email. */
  | {
      type: 'link';
      txId: string;
      mergeMerchant?: string;
      orderRef?: string;
      upiRef?: string;
      needsCheck?: boolean;
      checkReason?: string;
      exact?: boolean;
      /** Spends: what this email is. An alert link marks the row confirmed; a receipt link marks it as having one. */
      role?: 'alert' | 'receipt';
      /** A receipt matched to an alert (or the other way) by amount and date: never blocked by the same-sender rule. */
      crossRole?: boolean;
      /** Alert joining a receipt-only row: the bank's amount and payment method replace the receipt's. */
      confirm?: { amountPaise: number; paymentMethod?: string };
      /** Receipt joining an alert row: the shop's name (and category, when the row had none) replace the bank's. */
      receipt?: { merchant?: string; categoryId?: string };
    }
  | {
      type: 'refund';
      insert: NewTxRow;
      update: { id: string; status?: 'refunded'; counted_paise?: number } | null;
    };

export type PlanArgs = {
  x: Extraction;
  /**
   * Validation result. Required (and must be ok) for transaction-producing kinds;
   * optional for skips and for hints (trial_start / renewal_reminder), which may have
   * no usable amount. A transaction kind without an ok `v` throws.
   */
  v?: Validated & { ok: true };
  email: RawEmail;
  /** The user's transactions within ±180 days. */
  existing: Tx[];
  ruleCategoryId: string | null;
  categories: Category[];
  /** Bank/UPI reference for this message (see refs.ts). Different non-null refs are different payments. */
  upiRef?: string | null;
  /** The payee or payer is one the user said is their own account: a new spend or income is a transfer. */
  ownAccount?: boolean;
};

const DEDUP_DAYS = 2;
/** A receipt and its bank alert may differ by rounding: up to ₹1 apart is the same payment. */
const MATCH_PAISE = 100;
/** An order's emails (placed, packed, delivered) can span days; the same order number still names one purchase. */
const ORDER_REF_DAYS = 30;
const SPEND_KINDS = new Set(['debit', 'receipt', 'invoice', 'subscription_renewal']);

const MAX_PAISE = 10_000_000 * 100; // same bound as validation

function hintPaise(rupees: number | null): number {
  if (rupees === null || !Number.isFinite(rupees) || rupees <= 0) return 0;
  const p = Math.round(Number((rupees * 100).toFixed(4)));
  return p <= 0 || p > MAX_PAISE ? 0 : p;
}

function isBlankMerchant(m: string): boolean {
  const t = m.trim().toLowerCase();
  return t === '' || t === 'unknown';
}

function daysApart(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
}

function categoryByName(categories: Category[], name: string): Category | undefined {
  return categories.find((c) => c.name.toLowerCase() === name.toLowerCase());
}

function requireCategory(categories: Category[], name: string): string {
  const c = categoryByName(categories, name);
  if (!c) throw new Error(`Category "${name}" is missing`);
  return c.id;
}

/** Flag reasons the planner adds on top of the extraction's own (see FLAG_REASONS for the plain-words list). */
export const REASON = {
  noMerchantSameAmount: 'Same amount as another entry, and no shop name to tell them apart',
  refundedSameDay: 'Could be a repeat of a purchase refunded the same day',
  otherShopSameAmount: 'Same amount at a different shop within 2 days',
  severalMatches: 'Several entries could be this one',
  repeatRefund: 'Could be a second email about the same refund',
  refundNoPurchase: 'Refund with no matching purchase',
  sameSender: 'Same shop and amount within 2 days: a repeat purchase, or the same one twice?',
} as const;

/** Fills in check_reason on a flagged new row from the extraction's reasons when a branch did not name one. */
function withReason(row: NewTxRow, v: (Validated & { ok: true }) | undefined): NewTxRow {
  if (!row.needs_check) return { ...row, check_reason: null };
  if (row.check_reason) return row;
  return { ...row, check_reason: v?.reasons.join('; ') || 'Not sure' };
}

export function planIngest(args: PlanArgs): IngestAction {
  const core = planCore(args);
  const action: IngestAction =
    core.type === 'insert'
      ? { type: 'insert', row: withReason(core.row, args.v) }
      : core.type === 'refund'
        ? { ...core, insert: withReason(core.insert, args.v) }
        : core;
  if (!args.ownAccount || action.type !== 'insert') return action;
  const { row } = action;
  if (row.kind !== 'spend' && row.kind !== 'income') return action;
  return {
    type: 'insert',
    row: { ...row, kind: 'transfer', counted_paise: 0, needs_check: false, check_reason: null, transfer_side: row.kind === 'spend' ? 'out' : 'in' },
  };
}

function planCore(args: PlanArgs): IngestAction {
  const { x, v, existing, ruleCategoryId, categories } = args;

  if (x.kind === 'trial_start' || x.kind === 'renewal_reminder') {
    const merchant = v?.merchant ?? (tidyMerchant(x.merchant)?.trim() || 'Unknown');
    const amountPaise =
      v?.amountPaise ??
      hintPaise(x.amount_rupees);
    return {
      type: 'hint',
      hint: {
        merchantKey: merchantKey(merchant),
        merchant,
        amountPaise,
        cycle: x.cycle,
        nextRenewal: x.next_renewal,
        trialEnds: x.trial_ends,
      },
    };
  }

  if (x.kind === 'none' || !x.is_money_event) return { type: 'skip' };

  if (!v) throw new Error(`planIngest: kind "${x.kind}" needs a validated extraction`);

  const mKey = merchantKey(v.merchant);
  const otherId = requireCategory(categories, 'Other');
  const ruleFor = (kind: 'spend' | 'income'): string | null =>
    ruleCategoryId && categories.find((c) => c.id === ruleCategoryId)?.kind === kind ? ruleCategoryId : null;
  const aiCategoryId = v.categoryName ? categoryByName(categories, v.categoryName)?.id ?? null : null;

  const base = {
    occurred_on: v.date,
    amount_paise: v.amountPaise,
    merchant: v.merchant,
    merchant_key: mKey,
    source: 'email' as const,
    order_ref: x.order_ref,
    refund_of: null as string | null,
    ...(args.upiRef ? { upi_ref: args.upiRef } : {}),
    ...(x.payment_method?.trim() ? { payment_method: x.payment_method.trim().slice(0, 80) } : {}),
    confidence: x.confidence,
    status: 'active' as const,
  };

  if (x.kind === 'transfer') {
    return {
      type: 'insert',
      row: { ...base, kind: 'transfer', counted_paise: 0, category_id: otherId, needs_check: v.needsCheck },
    };
  }

  if (x.kind === 'credit') {
    const category = ruleFor('income') ?? requireCategory(categories, 'Income');
    return {
      type: 'insert',
      row: { ...base, kind: 'income', counted_paise: v.amountPaise, category_id: category, needs_check: v.needsCheck },
    };
  }

  if (x.kind === 'refund' || x.kind === 'cashback') {
    const dup = findDuplicate(args, v, x.kind);
    // Flagged: it could be a genuine second refund of the same amount, so ask the user.
    if (dup) return { type: 'link', txId: dup.id, needsCheck: true, checkReason: REASON.repeatRefund };
  }

  if (x.kind === 'refund') return planRefund(args, v, base, otherId);

  if (x.kind === 'cashback') return planCashback(args, v, base, otherId);

  if (x.kind === 'cash_withdrawal') {
    const merchant = isBlankMerchant(v.merchant) ? 'ATM' : v.merchant;
    return {
      type: 'insert',
      row: {
        ...base, merchant, merchant_key: merchantKey(merchant), kind: 'cash_out', counted_paise: 0, category_id: otherId,
        needs_check: x.confidence === 'low', check_reason: x.confidence === 'low' ? 'The email was hard to read' : null,
      },
    };
  }

  if (!SPEND_KINDS.has(x.kind)) return { type: 'skip' };

  // Spend. A bank or card alert ("debit") proves the money moved; anything else is the shop's own receipt.
  const role: 'alert' | 'receipt' = x.kind === 'debit' ? 'alert' : 'receipt';
  const peopleId = categoryByName(categories, 'People')?.id ?? null;
  const categoryId = ruleFor('spend') ?? (x.to_person ? peopleId : null) ?? aiCategoryId ?? otherId;
  const row: NewTxRow = {
    ...base,
    kind: 'spend',
    counted_paise: v.amountPaise,
    category_id: categoryId,
    needs_check: v.needsCheck,
    has_alert: role === 'alert',
    has_receipt: role === 'receipt',
  };

  const flagged = (why: string): IngestAction => ({
    type: 'insert',
    row: { ...row, needs_check: true, check_reason: [...v.reasons, why].join('; ') },
  });
  /** The refund rows of a purchase: their order refs name the original too (a refund email quotes the order). */
  const refundRowsOf = (t: Tx) => existing.filter((r) => r.kind === 'refund' && r.refundOf === t.id);
  const exactOrderRef = (t: Tx) =>
    !!x.order_ref && (t.orderRef === x.order_ref || refundRowsOf(t).some((r) => r.orderRef === x.order_ref));
  const exactUpiRef = (t: Tx) => !!args.upiRef && t.upiRef === args.upiRef;
  const samePurchase = (t: Tx) =>
    t.amountPaise === v.amountPaise &&
    daysApart(t.date, v.date) <= DEDUP_DAYS &&
    // Different order references prove different purchases.
    !(x.order_ref && t.orderRef && x.order_ref !== t.orderRef) &&
    // Likewise two different bank UPI references; a missing ref on either side proves nothing.
    !(args.upiRef && t.upiRef && args.upiRef !== t.upiRef);
  const sameMerchant = (t: Tx) => isBlankMerchant(t.merchant) || merchantKeysMatch(merchantKey(t.merchant), mKey);

  const linkable = (t: Tx) => (t.kind === 'spend' && (t.status === 'active' || t.status === 'refunded')) || t.kind === 'transfer';
  // 1. An exact order/UPI ref names the purchase: it wins over everything else, refunded or transfer rows included.
  // A bank UPI ref is the payment itself, so merchant spelling ("UPI-SWIGGY") does not matter; an order ref
  // still needs the merchant to agree (or this message to have none).
  const sameAmountByRef = (t: Tx) => t.amountPaise === v.amountPaise && daysApart(t.date, v.date) <= ORDER_REF_DAYS;
  const exact = existing.filter(
    (t) =>
      linkable(t) &&
      sameAmountByRef(t) &&
      (exactUpiRef(t) || (exactOrderRef(t) && (isBlankMerchant(v.merchant) || sameMerchant(t)))),
  );
  type Link = Extract<IngestAction, { type: 'link' }>;
  /** This email is the other half (alert or receipt) of row t. */
  const crossLink = (t: Tx): Link => {
    const link: Link = { type: 'link', txId: t.id, role, crossRole: true };
    if (role === 'alert') {
      link.confirm = { amountPaise: v.amountPaise, ...(row.payment_method ? { paymentMethod: row.payment_method } : {}) };
      if (isBlankMerchant(t.merchant) && !isBlankMerchant(v.merchant)) link.mergeMerchant = v.merchant;
    } else {
      link.receipt = {
        ...(isBlankMerchant(v.merchant) ? {} : { merchant: v.merchant }),
        ...(categoryId !== otherId && t.categoryId === otherId ? { categoryId } : {}),
      };
    }
    if (x.order_ref && !t.orderRef) link.orderRef = x.order_ref;
    if (args.upiRef && !t.upiRef) link.upiRef = args.upiRef;
    return link;
  };

  let pool: Tx[];
  if (exact.length > 0) {
    pool = exact;
  } else {
    // The bank's alert and the shop's receipt for one payment: amounts within ₹1 and dates within 2 days, whatever
    // each calls the shop. A receipt joins an alert that has no receipt yet; an alert joins a receipt-only row.
    // Never a payment to a person, a hand-typed row, or two alerts (those are two payments unless named the same).
    const gap = (t: Tx) => Math.abs(t.amountPaise - v.amountPaise);
    const cross = existing
      .filter(
        (t) =>
          t.kind === 'spend' &&
          t.status === 'active' &&
          t.source === 'email' &&
          (peopleId === null || t.categoryId !== peopleId) &&
          gap(t) <= MATCH_PAISE &&
          daysApart(t.date, v.date) <= DEDUP_DAYS &&
          !(x.order_ref && t.orderRef && x.order_ref !== t.orderRef) &&
          (role === 'alert' ? t.hasAlert === false : t.hasAlert !== false && !t.hasReceipt),
      )
      .sort((a, b) => gap(a) - gap(b) || daysApart(a.date, v.date) - daysApart(b.date, v.date));
    if (cross.length > 0) {
      const [best, next] = cross;
      if (next && gap(next) === gap(best) && daysApart(next.date, v.date) === daysApart(best.date, v.date)) {
        return flagged(REASON.severalMatches);
      }
      return crossLink(best);
    }
    // A refunded purchase takes a second email about itself, never a re-order: without an exact ref it is a
    // candidate only when this message is dated before the refund. On the refund's own day we can't tell.
    const refundDate = (t: Tx): string | null =>
      existing.filter((r) => r.kind === 'refund' && r.refundOf === t.id).reduce<string | null>((m, r) => (m === null || r.date < m ? r.date : m), null);
    const refunded = existing.filter((t) => t.kind === 'spend' && t.status === 'refunded' && samePurchase(t));
    const active = existing.filter((t) => t.kind === 'spend' && t.status === 'active' && samePurchase(t));
    // 2. Active spends; 3. link-only rows (a "Just a transfer" row, a refunded purchase): a link never changes
    // kind, status or counted amount. Link-only rows are considered only when no active spend matches.
    const linkOnly = [
      ...existing.filter((t) => t.kind === 'transfer' && samePurchase(t)),
      ...refunded.filter((t) => {
        const d = refundDate(t);
        return d !== null && v.date < d;
      }),
    ];
    const sameDayRefund = refunded.filter((t) => refundDate(t) === v.date);
    if (active.length === 0 && linkOnly.length === 0 && sameDayRefund.length === 0) return { type: 'insert', row };
    // Without a merchant we can't tell what this is: never link on amount alone.
    if (isBlankMerchant(v.merchant)) return flagged(REASON.noMerchantSameAmount);
    const activeSame = active.filter(sameMerchant);
    if (activeSame.length > 0) pool = activeSame;
    else {
      // A same-day refunded row from this merchant might be this message: never link past it, ask instead.
      if (sameDayRefund.some(sameMerchant)) return flagged(REASON.refundedSameDay);
      pool = linkOnly.filter(sameMerchant);
    }
  }
  if (pool.length !== 1) return flagged(pool.length === 0 ? REASON.otherShopSameAmount : REASON.severalMatches);

  const c = pool[0];
  const link: Link = { type: 'link', txId: c.id, role, ...(exact.length > 0 ? { exact: true } : {}) };
  if (isBlankMerchant(c.merchant)) link.mergeMerchant = v.merchant;
  if (x.order_ref && !c.orderRef) link.orderRef = x.order_ref;
  if (args.upiRef && !c.upiRef) link.upiRef = args.upiRef;
  return link;
}

/** An existing refund/cashback row for the same event (a second email about it). */
function findDuplicate(args: PlanArgs, v: Validated & { ok: true }, kind: 'refund' | 'cashback'): Tx | null {
  const key = merchantKey(v.merchant);
  return (
    args.existing.find(
      (t) =>
        t.kind === kind &&
        t.amountPaise === v.amountPaise &&
        daysApart(t.date, v.date) <= DEDUP_DAYS &&
        ((args.x.order_ref && t.orderRef && args.x.order_ref === t.orderRef) ||
          (!isBlankMerchant(t.merchant) && !isBlankMerchant(v.merchant) && merchantKeysMatch(merchantKey(t.merchant), key))),
    ) ?? null
  );
}

type Base = Omit<NewTxRow, 'kind' | 'counted_paise' | 'category_id' | 'needs_check'>;

/** Candidate originals for a refund or cashback, most recent first, exact amount preferred. */
function findOriginal(args: PlanArgs, v: Validated & { ok: true }, requireMerchant: boolean): Tx | null {
  const { x, existing } = args;
  const key = merchantKey(v.merchant);
  const matches = existing
    .filter((t) => {
      if (t.kind !== 'spend' || t.status !== 'active' || t.date > v.date) return false;
      if (x.order_ref && t.orderRef) return x.order_ref === t.orderRef;
      if (!requireMerchant) return false;
      return merchantKeysMatch(merchantKey(t.merchant), key) && v.amountPaise <= t.countedPaise;
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  return matches.find((t) => t.countedPaise === v.amountPaise) ?? matches[0] ?? null;
}

function planRefund(args: PlanArgs, v: Validated & { ok: true }, base: Base, otherId: string): IngestAction {
  const original = findOriginal(args, v, true);
  if (!original) {
    return {
      type: 'insert',
      row: { ...base, kind: 'refund', counted_paise: 0, category_id: args.ruleCategoryId && args.categories.find((c) => c.id === args.ruleCategoryId)?.kind === 'spend' ? args.ruleCategoryId : otherId, needs_check: true, check_reason: [...v.reasons, REASON.refundNoPurchase].join('; ') },
    };
  }
  const full = v.amountPaise >= original.countedPaise;
  return {
    type: 'refund',
    insert: {
      ...base,
      kind: 'refund',
      counted_paise: 0,
      category_id: original.categoryId,
      needs_check: v.needsCheck,
      refund_of: original.id,
    },
    update: full
      ? { id: original.id, status: 'refunded' }
      : { id: original.id, counted_paise: original.countedPaise - v.amountPaise },
  };
}

function planCashback(args: PlanArgs, v: Validated & { ok: true }, base: Base, otherId: string): IngestAction {
  // Only an order reference ties a cashback to a purchase (merchants usually differ).
  const original = args.x.order_ref ? findOriginal(args, v, false) : null;
  if (!original) {
    return {
      type: 'insert',
      row: { ...base, kind: 'cashback', counted_paise: v.amountPaise, category_id: otherId, needs_check: v.needsCheck },
    };
  }
  return {
    type: 'refund',
    insert: {
      ...base,
      kind: 'cashback',
      counted_paise: 0,
      category_id: original.categoryId,
      needs_check: v.needsCheck,
      refund_of: original.id,
    },
    update: { id: original.id, counted_paise: Math.max(0, original.countedPaise - v.amountPaise) },
  };
}
