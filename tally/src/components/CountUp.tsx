"use client";

import { useEffect, useState } from "react";
import { formatINR } from "@/lib/money/format";
import { countUpValue } from "@/lib/money/mascot";

const DURATION_MS = 400;

/**
 * A rupee amount that counts up from zero once, on first show. Screen readers get the final amount
 * straight away; with reduced motion the final amount shows at once.
 */
export function CountUp({ paise }: { paise: number }) {
  const [shown, setShown] = useState(paise);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || paise <= 0) {
      setShown(paise);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = (now - start) / DURATION_MS;
      setShown(countUpValue(paise, t));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    setShown(0);
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [paise]);
  return (
    <>
      <span aria-hidden="true">{formatINR(shown)}</span>
      <span className="sr-only">{formatINR(paise)}</span>
    </>
  );
}
