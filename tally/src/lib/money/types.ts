export type TxKind = 'spend' | 'income' | 'transfer' | 'refund' | 'cashback' | 'cash_out';

export type Tx = {
  id: string;
  date: string; // YYYY-MM-DD, Asia/Kolkata calendar date
  amountPaise: number;
  countedPaise: number;
  kind: TxKind;
  status: 'active' | 'refunded';
  merchant: string;
  categoryId: string;
  source: 'email' | 'quick';
  needsCheck: boolean;
  note: string | null;
  refundOf?: string | null;
  orderRef?: string | null;
  /** Bank UPI reference, set from SMS only. */
  upiRef?: string | null;
  /** Where a non-quick row came from, for list labels: 'sms' when every linked message is an SMS. Only set by listTransactions. */
  via?: 'email' | 'sms' | null;
  /** Set when a spend ('out') or income ('in') was turned into a transfer, so it can be put back. */
  transferSide?: 'out' | 'in' | null;
  /** Why Tally flagged it, when it did. */
  checkReason?: string | null;
  /** A bank or card alert backs it (false: only a shop's receipt, shown as Unconfirmed). Hand-typed rows: true. */
  hasAlert?: boolean;
  /** A shop's receipt or order email is linked to it. */
  hasReceipt?: boolean;
  /** How it was paid, as the alert or receipt says. */
  paymentMethod?: string | null;
};

export type Category = { id: string; name: string; kind: 'spend' | 'income'; sort: number; isSystem: boolean };
export type Budget = { categoryId: string; monthlyPaise: number };
export type Month = { year: number; month: number }; // month 1-12
