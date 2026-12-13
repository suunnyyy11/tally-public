"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveBudgetAction } from "@/app/(app)/actions";
import { useToast } from "@/components/Toast";

/** Whole-rupee budget input. Saves on blur or Enter; empty or 0 removes the budget. */
export function BudgetInput({ categoryId, name, rupees }: { categoryId: string; name: string; rupees: number | null }) {
  const initial = rupees == null ? "" : String(rupees);
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const toast = useToast();

  function save() {
    if (pending) return;
    setError(null);
    if (value.trim() === saved.trim()) return;
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof saveBudgetAction>>;
      try {
        res = await saveBudgetAction(categoryId, value);
      } catch {
        setError("Couldn't save. Check your connection and try again.");
        return;
      }
      if (!res.ok) {
        setError(res.error);
        return;
      }
      const shown = res.rupees ? String(res.rupees) : "";
      setValue(shown);
      setSaved(shown);
      toast.show(res.removed ? `${name} budget removed` : `Saved ${name} budget`);
      router.refresh();
    });
  }

  return (
    <div className="binput">
      <span className="rs" aria-hidden="true">₹</span>
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        inputMode="numeric"
        autoComplete="off"
        placeholder="Set budget"
        aria-label={`${name} monthly budget`}
        aria-invalid={error ? true : undefined}
        disabled={pending}
      />
      {error && (
        <p role="alert" className="flag" style={{ margin: "4px 0 0", fontSize: 13, gridColumn: "1 / -1" }}>
          {error}
        </p>
      )}
    </div>
  );
}
