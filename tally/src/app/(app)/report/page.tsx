import Link from "next/link";
import { Block } from "@/components/Block";
import { HeadsUpBox } from "@/components/HeadsUpBox";
import { ReportTable } from "@/components/ReportTable";
import { listHeadsUps } from "@/lib/data/alerts";
import { listCategories } from "@/lib/data/categories";
import { listReportRows } from "@/lib/data/transactions";
import { MONTHS_LONG, daysInMonth, formatDayMon, monthKey, monthOf, todayIST } from "@/lib/money/dates";
import { formatINR } from "@/lib/money/format";
import { buildReport, methodOf, type ReportRow } from "@/lib/money/report";
import type { Month } from "@/lib/money/types";
import { createServerSupabase } from "@/lib/supabase/server";
import { Empty } from "@/components/Empty";
import { Mascot } from "@/components/Mascot";
import { CountUp } from "@/components/CountUp";
import { listBudgets } from "@/lib/data/budgets";
import { firstTransactionDate } from "@/lib/data/transactions";
import { pastMonthWin } from "@/lib/money/mascot";

function parseMonth(v: unknown, today: Month): Month {
  if (typeof v !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) return today;
  const m = { year: Number(v.slice(0, 4)), month: Number(v.slice(5, 7)) };
  // Not after this month, not before 2000.
  if (m.year < 2000 || m.year * 12 + m.month > today.year * 12 + today.month) return today;
  return m;
}
const shift = (m: Month, n: number): Month => {
  const i = m.year * 12 + (m.month - 1) + n;
  return { year: Math.floor(i / 12), month: (i % 12) + 1 };
};

function Bars({ rows }: { rows: { label: string; paise: number }[] }) {
  if (rows.length === 0) return <Empty>Nothing spent.</Empty>;
  const max = Math.max(...rows.map((r) => r.paise));
  return (
    <div className="rbars">
      {rows.map((r) => (
        <div className="rbar" key={r.label}>
          <span className="nm">{r.label}</span>
          <span className="amt">{formatINR(r.paise)}</span>
          <div className="meter" aria-hidden="true"><i style={{ width: `${Math.max(1, (r.paise / max) * 100)}%` }} /></div>
        </div>
      ))}
    </div>
  );
}

function Section({ title, note, rows, from, detail, total }: {
  title: string; note: string; rows: ReportRow[]; from: string; detail: (r: ReportRow) => string; total?: number;
}) {
  return (
    <Block span={6}>
      <h2>{title} <span className="sub">{rows.length}{total !== undefined && total > 0 ? ` · ${formatINR(total)}` : ""}</span></h2>
      <p className="sub">{note}</p>
      {rows.length === 0 ? (
        <Empty>None this month.</Empty>
      ) : (
        <ul className="list">
          {rows.map((r) => (
            <li key={r.id}>
              <Link className="row" href={`/?tx=${r.id}&from=${encodeURIComponent(from)}`}>
                <span className="sub dt">{formatDayMon(r.date)}</span>
                <span className="rsec">
                  <span className="nm">{r.merchant || "Unknown"}</span>
                  <span className="sub">{detail(r)}</span>
                </span>
                <span className="amt">{formatINR(r.amountPaise)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}

export default async function ReportPage({ searchParams }: { searchParams: Promise<{ m?: string | string[] }> }) {
  const { m: mParam } = await searchParams;
  const today = todayIST();
  const m = parseMonth(mParam, monthOf(today));
  const key = monthKey(m);
  const sb = await createServerSupabase();
  const first = `${key}-01`;
  const last = `${key}-${String(daysInMonth(m)).padStart(2, "0")}`;
  const isNow = key === monthKey(monthOf(today));
  const [rows, categories, headsUps, budgets, firstDate] = await Promise.all([
    listReportRows(sb, first, last),
    listCategories(sb),
    // Bills still to come show only on the current month's report.
    listHeadsUps(sb, first, last, isNow ? today : "9999-12-31").catch(() => []),
    isNow ? Promise.resolve([]) : listBudgets(sb).catch(() => []),
    isNow ? Promise.resolve(null) : firstTransactionDate(sb).catch(() => null),
  ]);
  const r = buildReport(rows, categories, m);
  const from = `/report?m=${key}`;
  const prev = shift(m, -1);
  const next = shift(m, 1);
  const refunded = r.grossPaise - r.netPaise;
  const name = `${MONTHS_LONG[m.month - 1]} ${m.year}`;
  const spendIds = new Set(categories.filter((c) => c.kind === "spend").map((c) => c.id));
  const budgetTotal = budgets.filter((b) => spendIds.has(b.categoryId)).reduce((s, b) => s + b.monthlyPaise, 0);
  const under = pastMonthWin({ month: m, today, budgetPaise: budgetTotal > 0 ? budgetTotal : null, spentPaise: r.netPaise, firstDate });

  return (
    <div className="band bento report">
      <Block span={12}>
        <div className="mpick">
          <Link href={`/report?m=${monthKey(prev)}`} aria-label={`${MONTHS_LONG[prev.month - 1]} ${prev.year}`}>‹</Link>
          <h1>{name}{isNow ? " so far" : ""}</h1>
          {isNow ? <span aria-hidden="true" /> : <Link href={`/report?m=${monthKey(next)}`} aria-label={`${MONTHS_LONG[next.month - 1]} ${next.year}`}>›</Link>}
        </div>
      </Block>
      {under != null && (
        <Block span={12} className="cheer">
          <Mascot mood="happy" size={56} />
          <div>
            <h2>Under budget</h2>
            <p className="sub">{name} came in {formatINR(under)} under your budget.</p>
          </div>
        </Block>
      )}
      <HeadsUpBox items={headsUps} />
      <Block span={4} className="kpi">
        <p className="lab">Spent (net)</p>
        <p className="num"><CountUp paise={r.netPaise} /></p>
        <p className="sub">after refunds and cancellations</p>
      </Block>
      <Block span={4} className="kpi">
        <p className="lab">Bought (gross)</p>
        <p className="num">{formatINR(r.grossPaise)}</p>
        <p className="sub">{r.spends.length} purchases at full price</p>
      </Block>
      <Block span={4} className="kpi">
        <p className="lab">Came back</p>
        <p className="num">{formatINR(refunded)}</p>
        <p className="sub">refunds, cancellations, reversals</p>
      </Block>
      <Block span={6}>
        <h2>By category</h2>
        <Bars rows={r.byCategory.map((c) => ({ label: c.name, paise: c.paise }))} />
      </Block>
      <Block span={6}>
        <h2>By payment method</h2>
        <Bars rows={r.byMethod.map((x) => ({ label: x.method, paise: x.paise }))} />
      </Block>
      <Block span={12}>
        <h2>Top 10 shops</h2>
        {r.topMerchants.length === 0 ? (
          <Empty>Nothing spent.</Empty>
        ) : (
          <ol className="list rtop">
            {r.topMerchants.map((x) => (
              <li className="row" key={x.merchant}>
                <span className="mono">{(x.merchant[0] ?? "?").toUpperCase()}</span>
                <span className="nm">{x.merchant} <span className="sub">× {x.count}</span></span>
                <span className="amt">{formatINR(x.paise)}</span>
              </li>
            ))}
          </ol>
        )}
      </Block>
      <Block span={12}>
        <h2>Every purchase</h2>
        <ReportTable rows={r.spends} categories={categories} fileName={`tally-${key}.csv`} from={from} />
      </Block>
      <Section title="Refunds" note="Money back from a shop. Net spending already takes these off." rows={r.refunds} from={from}
        total={r.refunds.reduce((s, t) => s + t.amountPaise, 0)} detail={(t) => (t.kind === "cashback" ? "Cashback" : "Refund")} />
      <Section title="Zero-net" note="Cancelled orders and reversed charges: paid, then paid back in full." rows={r.zeroNet} from={from}
        detail={(t) => methodOf(t)} />
      <Section title="Cash out" note="ATM withdrawals. Not counted as spending." rows={r.cashOut} from={from}
        total={r.cashOut.reduce((s, t) => s + t.amountPaise, 0)} detail={(t) => methodOf(t)} />
      <Section title="Unclear" note="Tally was not sure about these. Open one to fix or confirm it." rows={r.unclear} from={from}
        detail={(t) => t.checkReason ?? "Not sure"} />
      <Section title="Unconfirmed" note="A shop's receipt with no payment alert from your bank. Counted, but check it was paid." rows={r.unconfirmed} from={from}
        total={r.unconfirmed.reduce((s, t) => s + t.countedPaise, 0)} detail={() => "Unconfirmed: no payment alert"} />
    </div>
  );
}
