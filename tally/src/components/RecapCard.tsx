import Link from "next/link";
import { Block } from "@/components/Block";
import type { RecapRow } from "@/lib/data/recaps";
import { MONTHS_LONG, formatDateRange, formatDayMon } from "@/lib/money/dates";
import { formatINR } from "@/lib/money/format";
import { cleanLabel } from "@/lib/text";

/** "12% below usual" / "8% above usual" / "in line with usual"; null when there is no usual to compare with. */
function versusUsual(total: number, usual: number | null): string | null {
  if (usual == null || usual <= 0) return null;
  const pct = Math.round((Math.abs(total - usual) / usual) * 100);
  if (pct === 0) return "in line with usual";
  return `${pct}% ${total < usual ? "below" : "above"} usual`;
}

export function recapTitle(r: RecapRow): string {
  if (r.period === "week") return `Week of ${formatDayMon(r.periodStart)}`;
  return `${MONTHS_LONG[Number(r.periodStart.slice(5, 7)) - 1]} in short`;
}

export function RecapCard({ recap, href }: { recap: RecapRow; href?: string }) {
  const d = recap.data;
  const title = recapTitle(recap);
  const vs = versusUsual(d.totalPaise, d.usualPaise);
  const head = [formatINR(d.totalPaise), vs].filter(Boolean).join(" · ");
  const top = (d.top ?? []).slice(0, 3);
  const renewed = d.renewed ?? [];
  const highlights = d.highlights ?? [];
  return (
    <Block span={6} className="recapcard">
      <p className="lab">
        {recap.period === "week" ? "Weekly recap" : "Monthly recap"} · {formatDateRange(recap.periodStart, recap.periodEnd)}
      </p>
      <h2>
        {href ? <Link href={href}>{title}</Link> : title}
        <span className="rhead"> · {head}</span>
      </h2>
      <p className="sub">{recap.wording}</p>
      {top.length > 0 && (
        <ul className="list rtop">
          {top.map((t) => (
            <li key={t.categoryId} className="rrow">
              <span className="clamp">{cleanLabel(t.name)}</span>
              <span className="amt">{formatINR(t.paise)}</span>
            </li>
          ))}
        </ul>
      )}
      {d.standout?.text && <p className="rstand">{d.standout.text}</p>}
      {recap.period === "month" && highlights.length > 0 && (
        <ul className="rhl">
          {highlights.map((h, i) => (
            <li key={i}>{h}</li>
          ))}
        </ul>
      )}
      {renewed.length > 0 && (
        <p className="sub">
          Renewed: {renewed.map((s) => `${cleanLabel(s.name)} ${formatINR(s.paise)}`).join(", ")}
        </p>
      )}
    </Block>
  );
}
