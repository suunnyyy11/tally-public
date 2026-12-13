"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  confirmSubscriptionAction,
  dismissSubscriptionAction,
  editSubscriptionAction,
} from "@/app/(app)/actions";
import { Block } from "@/components/Block";
import { useToast } from "@/components/Toast";
import { formatDayMon } from "@/lib/money/dates";
import { formatINR } from "@/lib/money/format";
import { MAX_NAME, type SubEdit } from "@/lib/data/subscriptions";
import { sameAmount, type SubFlag } from "@/lib/subs/view";
import type { SubRow } from "@/lib/suggest/rules";
import { cleanLabel } from "@/lib/text";

type Props = {
  sub: SubRow;
  flags: SubFlag[];
  /** Home link to the sub's last charge, when we know which transaction it was. */
  chargeHref: string | null;
};

function rupeeText(paise: number): string {
  return paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);
}

export function SubscriptionTile({ sub, flags, chargeHref }: Props) {
  const [mode, setMode] = useState<"view" | "edit" | "dismiss">("view");
  const [name, setName] = useState(sub.name);
  const [amount, setAmount] = useState(rupeeText(sub.amountPaise));
  const [cycle, setCycle] = useState<string>(sub.cycle);
  const [renewal, setRenewal] = useState(sub.nextRenewal ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const toast = useToast();

  const label = cleanLabel(sub.name) || "Subscription";
  const alert = flags.some((f) => f.alert);

  function run(fn: () => ReturnType<typeof confirmSubscriptionAction>, done: string) {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof fn>>;
      try {
        res = await fn();
      } catch {
        setError("Couldn't reach Tally. Check your connection and try again.");
        return;
      }
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setMode("view");
      toast.show(done);
      router.refresh();
    });
  }

  function save() {
    // Send only what changed, so e.g. renaming a zero-amount trial never re-submits its amount.
    const edit: SubEdit = {};
    if (name !== sub.name) edit.name = name;
    if (!sameAmount(amount, sub.amountPaise)) edit.amountPaise = amount;
    if (cycle !== sub.cycle) edit.cycle = cycle as "monthly" | "yearly";
    if (renewal && renewal !== (sub.nextRenewal ?? "")) edit.nextRenewal = renewal;
    if (Object.keys(edit).length === 0) {
      setMode("view");
      return;
    }
    run(() => editSubscriptionAction(sub.id, edit), `Saved ${cleanLabel(name) || label}`);
  }

  const price = formatINR(sub.amountPaise);

  return (
    <Block span={4} className={`stile${alert ? " warn" : ""}`}>
      <span className="nm" title={sub.name}>{label}</span>
      {chargeHref ? (
        <Link href={chargeHref} className="num lnk-num" aria-label={`${label} last charge, ${price}`}>
          {price}
        </Link>
      ) : (
        <span className="num">{price}</span>
      )}
      <span className="sub">
        {sub.cycle}
        {sub.nextRenewal ? ` · next ${formatDayMon(sub.nextRenewal)}` : ""}
        {sub.status === "detected" ? " · not confirmed" : ""}
      </span>
      {flags.map((f) => (
        <span key={f.kind} className={f.alert ? "pill" : "sub pillq"}>
          {f.text}
        </span>
      ))}

      {mode === "edit" && (
        <form
          className="sform"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <label>
            Name
            <input className="field" value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_NAME} />
          </label>
          <label>
            Amount (₹)
            <input className="field" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
          </label>
          <label>
            Cycle
            <select className="field" value={cycle} onChange={(e) => setCycle(e.target.value)}>
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
            </select>
          </label>
          <label>
            Next renewal
            <input className="field" type="date" value={renewal} onChange={(e) => setRenewal(e.target.value)} />
          </label>
          <div className="sbtns">
            <button type="submit" className="sbtn solid" disabled={pending}>Save</button>
            <button type="button" className="sbtn" disabled={pending} onClick={() => { setMode("view"); setError(null); }}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {mode === "dismiss" && (
        <div className="sform">
          <p className="sub" style={{ margin: 0 }}>Stop tracking {label}? It won&apos;t come back.</p>
          <div className="sbtns">
            <button
              type="button"
              className="sbtn solid"
              disabled={pending}
              onClick={() => run(() => dismissSubscriptionAction(sub.id), `Dismissed ${label}`)}
            >
              Yes, dismiss
            </button>
            <button type="button" className="sbtn" disabled={pending} onClick={() => setMode("view")}>
              Keep
            </button>
          </div>
        </div>
      )}

      {mode === "view" && (
        <div className="sbtns">
          {sub.status === "detected" && (
            <button
              type="button"
              className="sbtn solid"
              disabled={pending}
              onClick={() => run(() => confirmSubscriptionAction(sub.id), `Confirmed ${label}`)}
            >
              Confirm
            </button>
          )}
          <button type="button" className="sbtn" disabled={pending} onClick={() => setMode("edit")}>
            Edit
          </button>
          <button type="button" className="sbtn" disabled={pending} onClick={() => setMode("dismiss")}>
            Dismiss
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="flag" style={{ margin: 0, fontSize: 13 }}>
          {error}
        </p>
      )}
    </Block>
  );
}
