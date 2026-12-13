"use client";

import { useEffect, useState } from "react";
import { formatINR } from "@/lib/money/format";
import { Mascot } from "./Mascot";

const storeKey = (key: string) => `tally:celebrated:${key}`;

/** Home card for a month that ended under budget. Closing it hides it for that month on this device. */
export function Celebration({ monthKey, label, underPaise }: { monthKey: string; label: string; underPaise: number }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    try {
      setShown(localStorage.getItem(storeKey(monthKey)) !== "1");
    } catch {
      setShown(true);
    }
  }, [monthKey]);
  if (!shown) return null;
  return (
    <div className="blk s12 cheer" role="status">
      <Mascot mood="happy" size={72} className="bounce" />
      <div>
        <h2>You stayed under budget in {label}</h2>
        <p className="sub">{formatINR(underPaise)} left over. Nicely done.</p>
      </div>
      <button
        type="button"
        className="x"
        aria-label={`Close the ${label} under-budget note`}
        onClick={() => {
          try {
            localStorage.setItem(storeKey(monthKey), "1");
          } catch {}
          setShown(false);
        }}
      >
        ×
      </button>
    </div>
  );
}
