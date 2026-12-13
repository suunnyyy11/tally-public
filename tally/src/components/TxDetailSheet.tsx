"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { confirmTxAction, deleteTxAction, editTxAction, markTransferAction, setCategoryAction, unmarkTransferAction } from "@/app/(app)/actions";
import { formatDayMon } from "@/lib/money/dates";
import { formatINR } from "@/lib/money/format";
import type { Category, Tx } from "@/lib/money/types";
import type { TxEmail } from "@/lib/data/transactions";
import { safeFrom } from "@/lib/nav";
import { useToast } from "./Toast";

function longDate(date: string): string {
  return `${formatDayMon(date)} ${date.slice(0, 4)}`;
}

export function TxDetailSheet({
  tx,
  categories,
  emails = [],
  refunds = [],
  from,
}: {
  tx: Tx;
  categories: Category[];
  emails?: TxEmail[];
  refunds?: Tx[];
  /** Where to go on close, delete and save: a same-origin path, else Home. */
  from?: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [always, setAlways] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ merchant: tx.merchant ?? "", amount: String(tx.amountPaise / 100), date: tx.date });
  const named = !["", "unknown"].includes((tx.merchant ?? "").trim().toLowerCase());
  const [pending, startTransition] = useTransition();

  const back = safeFrom(from) ?? "/";
  const fromQs = back === "/" ? "" : `&from=${encodeURIComponent(back)}`;
  const close = () => router.replace(back, { scroll: false });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") router.replace(back, { scroll: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, back]);

  // Income can only sit in income categories and spends in spend ones.
  const refunded = tx.status === "refunded";
  const refundRows = refunds.filter((r) => r.kind === "refund");
  const refundedSum = refundRows.reduce((sum, r) => sum + r.amountPaise, 0);
  const partial = !refunded && tx.kind === "spend" && refundedSum > 0 && tx.countedPaise < tx.amountPaise;
  const kind = tx.kind === "income" ? "income" : "spend";
  const options = categories.filter((c) => c.kind === kind || c.id === tx.categoryId);

  function change(categoryId: string) {
    if (categoryId === tx.categoryId) return;
    setError(null);
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof setCategoryAction>>;
      try {
        res = await setCategoryAction(tx.id, categoryId);
      } catch {
        setError("Couldn't save. Check your connection and try again.");
        return;
      }
      if (!res.ok) {
        setError(res.error);
        return;
      }
      const name = categories.find((c) => c.id === categoryId)?.name ?? "";
      toast.show(`Moved to ${name}. Future ${tx.merchant || "similar"} spends will go there too.`);
      router.replace(back, { scroll: false });
      router.refresh();
    });
  }

  function run(fn: () => ReturnType<typeof markTransferAction>, done: string) {
    setError(null);
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof markTransferAction>>;
      try {
        res = await fn();
      } catch {
        setError("Couldn't save. Check your connection and try again.");
        return;
      }
      if (!res.ok) {
        setError(res.error);
        return;
      }
      toast.show(done);
      router.refresh();
    });
  }

  function remove() {
    setError(null);
    startTransition(async () => {
      let ok = false;
      try {
        ok = await deleteTxAction(tx.id);
      } catch {
        ok = false;
      }
      if (!ok) {
        setError("Couldn't delete. Check your connection and try again.");
        return;
      }
      toast.show("Deleted.");
      router.replace(back, { scroll: false });
      router.refresh();
    });
  }

  function save() {
    setError(null);
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof editTxAction>>;
      try {
        res = await editTxAction(tx.id, form);
      } catch {
        setError("Couldn't save. Check your connection and try again.");
        return;
      }
      if (!res.ok) {
        setError(res.error);
        return;
      }
      toast.show("Saved.");
      setEditing(false);
      router.refresh();
    });
  }

  return (
    <div
      className="sheet on"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="panel" role="dialog" aria-modal="true" aria-label="Transaction details">
        <p className="lab">
          {longDate(tx.date)} · {tx.source === "quick" ? "quick add" : emails.length > 0 && emails.every((e) => e.sender === "SMS") ? "read from SMS" : "read from email"}
        </p>
        <div className={refunded ? "num big struck" : "num big"} style={{ fontSize: 56 }}>
          {tx.kind === "income" ? "+" : ""}
          {formatINR(tx.amountPaise)}
        </div>
        {refunded && <p className="sub"><b>Refunded</b></p>}
        {partial && (
          <p className="sub">
            {formatINR(tx.amountPaise)} · {formatINR(refundedSum)} refunded · <b>{formatINR(tx.countedPaise)} counts</b>
          </p>
        )}
        {refunds.length > 0 && (
          <p className="sub">
            {refunds.map((r, i) => (
              <span key={r.id}>
                {i > 0 && ", "}
                <Link href={`?tx=${r.id}${fromQs}`} replace scroll={false}>
                  {r.kind === "cashback" ? "Cashback" : "Refund of"} {formatINR(r.amountPaise)} on {longDate(r.date)}
                </Link>
              </span>
            ))}
          </p>
        )}
        {tx.kind === "refund" && tx.refundOf && (
          <p className="sub">
            <Link href={`?tx=${tx.refundOf}${fromQs}`} replace scroll={false}>
              See the original purchase
            </Link>
          </p>
        )}
        {tx.kind === "transfer" && (
          <p className="sub">
            {tx.transferSide
              ? "Moved between your own accounts. It counts as neither spending nor money in."
              : "Marked as a transfer. It does not count as spending."}
          </p>
        )}
        <h2 style={{ marginTop: 8 }}>{tx.merchant || "Unknown"}</h2>
        {tx.needsCheck && (
          <div style={{ marginBottom: 12 }}>
            <p className="chk" style={{ margin: "0 0 4px" }}>Tally isn&apos;t sure about this one</p>
            {tx.checkReason && (
              <p className="sub" style={{ margin: "0 0 8px" }}>
                {tx.checkReason}
              </p>
            )}
            <button className="go ghost" disabled={pending} onClick={() => run(() => confirmTxAction(tx.id), "Marked as correct.")}>
              Looks right
            </button>
          </div>
        )}
        {tx.source === "quick" && <p className="sub">You added this with quick add.</p>}
        <label className="lab" htmlFor="tx-cat">
          Category
        </label>
        <select
          className="field"
          id="tx-cat"
          value={tx.categoryId}
          disabled={pending}
          onChange={(e) => change(e.target.value)}
        >
          {options.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {error && (
          <p role="alert" style={{ color: "var(--red)", margin: "-8px 0 14px", fontWeight: 600 }}>
            {error}
          </p>
        )}
        {(tx.kind === "spend" || tx.kind === "income" || (tx.kind === "refund" && !tx.refundOf)) && (
          <>
            {named && tx.kind !== "refund" && (
              <label className="sub" style={{ display: "flex", gap: 10, alignItems: "center", margin: "0 0 10px", minHeight: 44 }}>
                <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} style={{ width: 20, height: 20 }} />
                {tx.merchant} is my own account: always treat it as a transfer
              </label>
            )}
            <button
              className="go ghost"
              style={{ marginBottom: 12 }}
              disabled={pending}
              onClick={() =>
                run(
                  () => markTransferAction(tx.id, named && always),
                  named && always ? `Marked as a transfer. ${tx.merchant} will always be a transfer.` : "Marked as a transfer.",
                )
              }
            >
              Just a transfer
            </button>
          </>
        )}
        {tx.kind === "transfer" && tx.transferSide && (
          <button
            className="go ghost"
            style={{ marginBottom: 12 }}
            disabled={pending}
            onClick={() => run(() => unmarkTransferAction(tx.id), "Put back. Tally won't treat it as a transfer again.")}
          >
            Not a transfer
          </button>
        )}
        {editing ? (
          <form
            className="txedit"
            aria-label="Edit entry"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <label className="lab" htmlFor="tx-name">Shop or person</label>
            <input className="field" id="tx-name" value={form.merchant} maxLength={80} onChange={(e) => setForm({ ...form, merchant: e.target.value })} />
            <label className="lab" htmlFor="tx-amt">Amount (₹)</label>
            <input className="field" id="tx-amt" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
            <label className="lab" htmlFor="tx-date">Date</label>
            <input className="field" id="tx-date" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <button className="go" type="submit" disabled={pending}>
                {pending ? "Saving…" : "Save"}
              </button>
              <button className="go" type="button" style={{ background: "var(--soft)", color: "var(--ink)" }} onClick={() => setEditing(false)}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <button className="go ghost" style={{ marginBottom: 12 }} disabled={pending} onClick={() => setEditing(true)}>
            Edit name, amount or date
          </button>
        )}
        {confirming ? (
          <div style={{ marginBottom: 12 }}>
            {tx.source !== "quick" && <p className="sub" style={{ margin: "0 0 8px" }}>Tally won&apos;t add it back from that email.</p>}
            <div role="group" aria-label="Confirm delete" style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <button className="go" style={{ background: "var(--red)" }} disabled={pending} onClick={remove}>
                Yes, delete
              </button>
              <button className="go" style={{ background: "var(--soft)", color: "var(--ink)" }} onClick={() => setConfirming(false)}>
                Keep it
              </button>
            </div>
          </div>
          ) : (
            <button
              className="go"
              style={{ background: "var(--bg)", color: "var(--red)", border: "1px solid var(--red)", marginBottom: 12 }}
              onClick={() => setConfirming(true)}
            >
              Delete
            </button>
          )}
        <button className="go" onClick={close}>
          Done
        </button>
      </div>
    </div>
  );
}
