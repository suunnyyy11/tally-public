"use client";

import { useEffect, useRef, useState } from "react";
import { formatINR } from "@/lib/money/format";
import { youLabelPosition } from "@/lib/chartLabels";
import { daysInMonth, monthOf } from "@/lib/money/dates";

type Props = {
  /** Cumulative spend per day, index 0 = day 1, up to today. */
  cumulative: number[];
  /** Usual cumulative spend per day (up to 31 entries), or null with no history. */
  usual: number[] | null;
  budgetPaise: number | null;
  today: string;
};

export function PaceChart({ cumulative, usual, budgetPaise, today }: Props) {
  const ref = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { w: W, h: H } = size;
  const dim = daysInMonth(monthOf(today));
  const day = Math.min(cumulative.length, dim);
  const monthName = new Date(`${today.slice(0, 7)}-01T00:00:00Z`).toLocaleString("en-GB", { month: "short", timeZone: "UTC" });

  let body: React.ReactNode = null;
  if (W > 0 && H > 0 && day > 0) {
    const L = 8;
    const R = W < 520 ? 76 : 100;
    const T = 24;
    const B = 28;
    const usualEnd = usual ? (usual[dim - 1] ?? usual[usual.length - 1] ?? 0) : 0;
    const spent = cumulative[day - 1] ?? 0;
    const ymax = Math.max(budgetPaise ?? 0, usualEnd, spent, 1) * 1.08;
    const x = (d: number) => L + (dim > 1 ? ((d - 1) / (dim - 1)) * (W - L - R) : 0);
    const y = (v: number) => T + (1 - v / ymax) * (H - T - B);
    const me = cumulative.slice(0, day).map((v, i) => `${x(i + 1)},${y(v)}`).join(" ");
    const up = usual ? usual.slice(0, dim).map((v, i) => `${x(i + 1)},${y(v)}`).join(" ") : null;
    const tickDays = W < 520 ? [1, 15, dim] : [1, 8, 15, 22, dim];
    const lx = W - R + 8;
    // Usual label is pushed below the budget label when the two would collide.
    const usualLabelY =
      budgetPaise != null && Math.abs(y(usualEnd) - y(budgetPaise)) < 34 ? y(budgetPaise) + 40 : y(usualEnd) + 4;
    const youText = `You ${formatINR(spent)}`;
    const you = youLabelPosition({
      dotX: x(day),
      dotY: y(spent),
      plotRight: W - R,
      textWidth: youText.length * 7.5,
      avoidYs: [...(budgetPaise != null ? [y(budgetPaise) + 4] : []), ...(up ? [usualLabelY] : [])],
      minY: T - 6,
      maxY: H - B - 6,
    });
    body = (
      <>
        <line x1={L} x2={W - R} y1={H - B} y2={H - B} stroke="var(--line)" />
        {budgetPaise != null && (
          <>
            <line x1={L} x2={W - R} y1={y(budgetPaise)} y2={y(budgetPaise)} stroke="var(--red)" strokeWidth={1.5} />
            <text className="r" x={lx} y={y(budgetPaise) + 4}>Budget</text>
            <text x={lx} y={y(budgetPaise) + 20}>{formatINR(budgetPaise)}</text>
          </>
        )}
        {up && (
          <>
            <polyline points={up} fill="none" stroke="var(--mute)" strokeWidth={2} strokeDasharray="5 5" />
            <text x={lx} y={usualLabelY}>Usual</text>
          </>
        )}
        <polygon
          points={`${x(1)},${H - B} ${me} ${x(day)},${H - B}`}
          fill="color-mix(in srgb,var(--ink) 14%,transparent)"
        />
        <polyline points={me} fill="none" stroke="var(--ink)" strokeWidth={3} />
        <circle cx={x(day)} cy={y(spent)} r={5} fill="var(--ink)" />
        <text className="k" x={you.x} y={you.y} textAnchor={you.anchor}>{youText}</text>
        {tickDays.map((d) => (
          <text key={d} x={x(d)} y={H - 6} textAnchor="middle">{d} {monthName}</text>
        ))}
      </>
    );
  }

  return (
    <div className="fig">
      <svg ref={ref} role="img" aria-label="Cumulative spending this month versus usual pace and budget">
        {body}
      </svg>
    </div>
  );
}
