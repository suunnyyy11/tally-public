import { MONTHS_SHORT } from "@/lib/money/dates";
import type { Month } from "@/lib/money/types";
import { Empty } from "@/components/Empty";

function short(paise: number): string {
  const rupees = Math.round(paise / 100);
  return rupees >= 1000 ? `${Math.round(rupees / 1000)}k` : String(rupees);
}

export function InOutBars({ rows }: { rows: { month: Month; inPaise: number; outPaise: number }[] }) {
  const max = Math.max(...rows.map((r) => Math.max(r.inPaise, r.outPaise))) * 1.35;
  if (!(max > 0)) return <Empty>Nothing logged yet.</Empty>;
  return (
    <div>
      {rows.map((r) => (
        <div className="br" key={`${r.month.year}-${r.month.month}`}>
          <span className="sub">{MONTHS_SHORT[r.month.month - 1]}</span>
          <div className="bx">
            <div className="b" style={{ width: `${(r.inPaise / max) * 100}%`, background: "var(--mute)" }}>
              {r.inPaise > 0 && <span>in {short(r.inPaise)}</span>}
            </div>
            <div className="b" style={{ width: `${(r.outPaise / max) * 100}%`, background: "var(--ink)" }}>
              {r.outPaise > 0 && <span>out {short(r.outPaise)}</span>}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
