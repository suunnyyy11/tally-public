import Link from "next/link";
import { addDays, formatDayMon } from "@/lib/money/dates";
import { formatINR } from "@/lib/money/format";
import type { Category, Tx } from "@/lib/money/types";
import { Empty } from "@/components/Empty";
import type { Mood } from "@/lib/money/mascot";

function dayLabel(date: string, today: string): string {
  if (date === today) return "Today";
  if (date === addDays(today, -1)) return "Yesterday";
  return formatDayMon(date);
}

export function TxList({
  txs,
  categories,
  today,
  txHref = (id) => `?tx=${id}`,
  emptyMood = "happy",
}: {
  txs: Tx[];
  categories: Category[];
  today: string;
  /** Where a row links to; defaults to opening the detail sheet on the current page. */
  txHref?: (id: string) => string;
  /** Paisa's mood when the list is empty: worried when Gmail needs reconnecting. */
  emptyMood?: Mood;
}) {
  if (txs.length === 0) return <Empty mood={emptyMood}>{emptyMood === "happy" ? "Nothing yet." : "Nothing yet. Reconnect Gmail so Tally can read new spends."}</Empty>;
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const groups: { date: string; rows: Tx[] }[] = [];
  for (const t of txs) {
    const last = groups[groups.length - 1];
    if (last && last.date === t.date) last.rows.push(t);
    else groups.push({ date: t.date, rows: [t] });
  }
  return (
    <>
      {groups.map((g) => (
        <div key={g.date}>
          <p className="day">{dayLabel(g.date, today)}</p>
          {g.rows.map((t) => (
            <Link key={t.id} className="row" href={txHref(t.id)}>
              <span className="mono">{(t.merchant.replace("UPI to ", "")[0] ?? "?").toUpperCase()}</span>
              <span>
                <div className="nm">{t.merchant || names.get(t.categoryId) || "Unknown"}</div>
                <div className="sub">
                  {t.needsCheck && (
                    <>
                      <span className="chk">check</span>
                      {" · "}
                    </>
                  )}
                  {t.status === "refunded" && (
                    <>
                      <span className="chk">refunded</span>
                      {" · "}
                    </>
                  )}
                  {names.get(t.categoryId) ?? "Uncategorised"} · {t.source === "quick" ? "quick add" : t.via === "sms" ? "from SMS" : "from email"}
                </div>
              </span>
              <span className={t.status === "refunded" ? "amt struck" : "amt"}>
                {t.kind === "income" ? "+" : ""}
                {formatINR(t.amountPaise)}
              </span>
            </Link>
          ))}
        </div>
      ))}
    </>
  );
}
