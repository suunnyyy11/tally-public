"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { applySuggestedBudgetsAction } from "@/app/(app)/actions";
import { useToast } from "@/components/Toast";

export function SuggestBudgets() {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const toast = useToast();

  return (
    <>
      <button
        type="button"
        className="go"
        style={{ width: "auto", padding: "0 18px", marginTop: 14 }}
        disabled={pending}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            let res: Awaited<ReturnType<typeof applySuggestedBudgetsAction>>;
            try {
              res = await applySuggestedBudgetsAction();
            } catch {
              return setError("Couldn't save. Check your connection and try again.");
            }
            if (!res.ok) return setError(res.error);
            toast.show("Saved suggested budgets");
            router.refresh();
          });
        }}
      >
        Use suggested budgets
      </button>
      {error && (
        <p role="alert" className="flag" style={{ margin: "8px 0 0" }}>
          {error}
        </p>
      )}
    </>
  );
}
