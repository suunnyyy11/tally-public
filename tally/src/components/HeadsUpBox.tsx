"use client";

import { useState } from "react";
import { dismissHeadsUpAction } from "@/app/(app)/actions";
import type { HeadsUp } from "@/lib/data/alerts";
import { formatDayMon } from "@/lib/money/dates";
import { formatINR } from "@/lib/money/format";
import { gmailLink } from "@/lib/money/report";

export function HeadsUpBox({ items }: { items: HeadsUp[] }) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const shown = items.filter((i) => !hidden.has(i.id));
  if (shown.length === 0) return null;
  return (
    <div className="blk s12 headsup" role="region" aria-label="Heads-up">
      <h2>Heads-up</h2>
      <ul className="list">
        {shown.map((i) => (
          <li key={i.id} className={`card${i.kind === "bill_due" ? "" : " alert"}`}>
            <p className="t">{i.title}</p>
            <p className="s">
              {[
                i.amountPaise ? formatINR(i.amountPaise) : null,
                i.dueOn ? `due ${formatDayMon(i.dueOn)}` : null,
                `email of ${formatDayMon(i.receivedOn)}`,
              ].filter(Boolean).join(" · ")}{" · "}
              <a href={gmailLink(i.gmailId)} target="_blank" rel="noreferrer">Open email</a>
            </p>
            <button
              type="button"
              className="x"
              aria-label={`Hide: ${i.title}`}
              onClick={async () => {
                setHidden((h) => new Set(h).add(i.id));
                const r = await dismissHeadsUpAction(i.id);
                if (!r.ok) setHidden((h) => { const n = new Set(h); n.delete(i.id); return n; });
              }}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
