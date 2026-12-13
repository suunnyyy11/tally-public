"use client";

import { useEffect, type RefObject, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { quickAddAction, undoQuickAddAction } from "@/app/(app)/actions";
import { parseAmountToPaise, formatINR } from "@/lib/money/format";
import type { Category } from "@/lib/money/types";
import { useToast } from "./Toast";

type Props = {
  open: boolean;
  onClose: () => void;
  categories: Category[];
  lastUsedIds: string[];
  amountRef: RefObject<HTMLInputElement | null>;
};

export function QuickAddSheet({ open, onClose, categories, lastUsedIds, amountRef }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState("");
  const [pending, startTransition] = useTransition();
  const [saved, setSaved] = useState(false);

  // Last used first, then the rest in their normal order.
  const ordered = [
    ...lastUsedIds.map((id) => categories.find((c) => c.id === id)).filter((c): c is Category => !!c),
    ...categories.filter((c) => !lastUsedIds.includes(c.id)),
  ];
  const firstId = ordered[0]?.id ?? "";

  useEffect(() => {
    if (!open) return;
    setAmount("");
    setNote("");
    setError(null);
    setSaved(false);
    setCategoryId(firstId);
    amountRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when the sheet opens
  }, [open]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseAmountToPaise(amount);
    if (!parsed.ok) {
      setError(parsed.error);
      amountRef.current?.focus();
      return;
    }
    setError(null);
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof quickAddAction>>;
      try {
        res = await quickAddAction({ amount, categoryId, note: note || undefined });
      } catch {
        setError("Couldn't save. Check your connection and try again.");
        return;
      }
      if (!res.ok) {
        setError(res.error);
        return;
      }
      const name = categories.find((c) => c.id === categoryId)?.name ?? "";
      // A short tick in the sheet before it closes, so the save is felt, not just read in the toast.
      setSaved(true);
      await new Promise((r) => setTimeout(r, 350));
      onClose();
      toast.show(`Added ${formatINR(parsed.paise)} to ${name}`, async () => {
        try {
          if (!(await undoQuickAddAction(res.id))) throw new Error("nothing deleted");
        } catch {
          toast.show("Couldn't undo. Try again.");
          return;
        }
        router.refresh();
      });
      router.refresh();
    });
  }

  return (
    <div
      className={`sheet${open ? " on" : ""}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="panel" role="dialog" aria-modal="true" aria-label="Quick add a spend" onSubmit={submit}>
        <div className="amtin">
          <span>₹</span>
          <input
            ref={amountRef}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            placeholder="0"
            aria-label="Amount"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "qa-error" : undefined}
            autoComplete="off"
          />
        </div>
        {error && (
          <p id="qa-error" role="alert" style={{ color: "var(--red)", margin: "-8px 0 14px", fontWeight: 600 }}>
            {error}
          </p>
        )}
        <div className="chips" role="group" aria-label="Category">
          {ordered.map((c) => (
            <button key={c.id} type="button" aria-pressed={c.id === categoryId} onClick={() => setCategoryId(c.id)}>
              {c.name}
            </button>
          ))}
        </div>
        <input
          className="field"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note (optional)"
          aria-label="Note"
          autoComplete="off"
        />
        <button className={`go${saved ? " saved" : ""}`} type="submit" disabled={pending || saved}>
          {saved ? (
            <>
              <svg className="tick" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
                <path d="M5 12.5 L10 17.5 L19 7" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" pathLength={1} />
              </svg>
              Added
            </>
          ) : pending ? "Adding…" : "Add"}
        </button>
      </form>
    </div>
  );
}
