import Link from "next/link";
import { formatDayMon } from "@/lib/money/dates";
import { formatINR } from "@/lib/money/format";
import { heatLevels } from "@/lib/money/insights";

/** Weeks run down the columns, Monday first; leading blanks line the first day up with its weekday. */
export function Heatmap({ days, picked }: { days: { date: string; paise: number }[]; picked: string | null }) {
  const levels = heatLevels(days.map((d) => d.paise));
  const lead = (new Date(`${days[0].date}T00:00:00Z`).getUTCDay() + 6) % 7;
  return (
    <>
      <div className="heat">
        {Array.from({ length: lead }, (_, i) => (
          <span key={`pad${i}`} aria-hidden="true" />
        ))}
        {days.map((d, i) => (
          <Link
            key={d.date}
            href={`?day=${d.date}`}
            scroll={false}
            data-l={levels[i]}
            aria-current={d.date === picked ? "date" : undefined}
            aria-label={`${formatDayMon(d.date)}: ${formatINR(d.paise)}`}
            title={`${formatDayMon(d.date)}: ${formatINR(d.paise)}`}
          />
        ))}
      </div>
      <div className="legend">
        Less <i style={{ background: "var(--card)" }} />
        <i style={{ background: "color-mix(in srgb,var(--ink) 40%,var(--card))" }} />
        <i style={{ background: "color-mix(in srgb,var(--ink) 65%,var(--card))" }} />
        <i style={{ background: "var(--ink)" }} /> More · tap a day
      </div>
    </>
  );
}

