"use client";

import { useState } from "react";
import { arcPath, donutSlices } from "@/lib/money/donut";
import { formatINR } from "@/lib/money/format";
import type { Category } from "@/lib/money/types";
import { Empty } from "@/components/Empty";

export type DonutMonth = { key: string; label: string; spent: Record<string, number> };

const SIZE = 220;
const R = 104;
const INNER = 70;
const C = SIZE / 2;

/** Spending by category for one month, as a donut with an exact list beside it. Month and categories are filters. */
export function SpendDonut({ months, categories }: { months: DonutMonth[]; categories: Category[] }) {
  const [mi, setMi] = useState(0);
  /** Categories switched off; empty = all on. */
  const [off, setOff] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<string | null>(null);

  const month = months[mi];
  const used = categories.filter((c) => c.kind === "spend" && months.some((m) => (m.spent[c.id] ?? 0) > 0));
  const include = off.size === 0 ? null : new Set(used.map((c) => c.id).filter((id) => !off.has(id)));
  const { slices, totalPaise } = donutSlices(month.spent, categories, include);
  const shown = hover ? slices.find((s) => s.key === hover) : undefined;

  const toggle = (id: string) =>
    setOff((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next.size === used.length ? new Set() : next; // switching everything off means "show all"
    });

  let a = 0;
  const arcs = slices.map((s) => {
    const sweep = (s.paise / totalPaise) * Math.PI * 2;
    // A single slice is a full ring: draw it as two halves so the arc has a start and an end.
    const d =
      slices.length === 1
        ? `${arcPath(C, C, R, INNER, 0, Math.PI)} ${arcPath(C, C, R, INNER, Math.PI, Math.PI * 2)}`
        : arcPath(C, C, R, INNER, a, a + sweep);
    a += sweep;
    return { s, d };
  });

  return (
    <div className="donut">
      <div className="chips" role="group" aria-label="Month">
        {months.map((m, i) => (
          <button key={m.key} type="button" aria-pressed={i === mi} onClick={() => setMi(i)}>
            {m.label}
          </button>
        ))}
      </div>
      <div className="chips small" role="group" aria-label="Categories">
        {used.map((c) => (
          <button key={c.id} type="button" aria-pressed={!off.has(c.id)} onClick={() => toggle(c.id)}>
            {c.name}
          </button>
        ))}
      </div>
      {slices.length === 0 ? (
        <Empty>Nothing spent{off.size > 0 ? " in these categories" : ""} in {month.label}.</Empty>
      ) : (
        <div className="donut-body">
          <svg viewBox={`0 0 ${SIZE} ${SIZE}`} width={SIZE} height={SIZE} role="img" aria-label={`Spending by category, ${month.label}: ${formatINR(totalPaise)}`}>
            {arcs.map(({ s, d }) => (
              <path
                key={s.key}
                d={d}
                className={s.colour === null ? "slice hue-rest" : `slice hue${s.colour}`}
                opacity={hover && hover !== s.key ? 0.35 : 1}
                onMouseEnter={() => setHover(s.key)}
                onMouseLeave={() => setHover(null)}
                onClick={() => setHover((h) => (h === s.key ? null : s.key))}
              >
                <title>{`${s.name}: ${formatINR(s.paise)}`}</title>
              </path>
            ))}
            <text x={C} y={C - 6} textAnchor="middle" className="donut-lab">
              {shown ? shown.name : "Spent"}
            </text>
            <text x={C} y={C + 20} textAnchor="middle" className="donut-num">
              {formatINR(shown ? shown.paise : totalPaise)}
            </text>
          </svg>
          <ul className="list donut-list">
            {slices.map((s) => (
              <li
                className="row"
                key={s.key}
                onMouseEnter={() => setHover(s.key)}
                onMouseLeave={() => setHover(null)}
              >
                <span className={s.colour === null ? "sw hue-rest" : `sw hue${s.colour}`} aria-hidden="true" />
                <span className="nm">{s.name}</span>
                <span className="amt">
                  {formatINR(s.paise)} <span className="sub">{Math.round((s.paise / totalPaise) * 100)}%</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
