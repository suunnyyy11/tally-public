"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Category } from "@/lib/money/types";
import { QuickAddSheet } from "./QuickAddSheet";

export function QuickAddFab({ categories, lastUsedIds }: { categories: Category[]; lastUsedIds: string[] }) {
  const [open, setOpen] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <button className="fab" type="button" aria-label="Quick add a spend" onClick={() => {
          // Focus inside the tap so iOS opens the keyboard: render the sheet first, then focus.
          flushSync(() => setOpen(true));
          amountRef.current?.focus();
        }}>
        +
      </button>
      <QuickAddSheet open={open} onClose={() => setOpen(false)} categories={categories} lastUsedIds={lastUsedIds} amountRef={amountRef} />
    </>
  );
}
