"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { setCategoryAction } from "@/app/(app)/actions";
import { useToast } from "@/components/Toast";
import { formatDayMon } from "@/lib/money/dates";
import { formatINR } from "@/lib/money/format";
import { gmailLink, methodOf, reportCsv, type ReportRow } from "@/lib/money/report";
import type { Category } from "@/lib/money/types";

type SortKey = "date" | "merchant" | "amount" | "category" | "method";

export function ReportTable({
  rows,
  categories,
  fileName,
  from,
}: {
  rows: ReportRow[];
  categories: Category[];
  fileName: string;
  /** Where the detail screen returns to. */
  from: string;
}) {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "date", desc: true });
  const [cats, setCats] = useState<Record<string, string>>({});
  const spendCats = categories.filter((c) => c.kind === "spend");
  const names = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);

  const current = useMemo(() => rows.map((r) => (cats[r.id] ? { ...r, categoryId: cats[r.id] } : r)), [rows, cats]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const hit = (r: ReportRow) =>
      !needle ||
      [r.merchant, names.get(r.categoryId) ?? "", methodOf(r), r.checkReason ?? "", r.date].some((s) => s.toLowerCase().includes(needle));
    const val = (r: ReportRow): string | number =>
      sort.key === "amount" ? r.amountPaise
      : sort.key === "merchant" ? r.merchant.toLowerCase()
      : sort.key === "category" ? (names.get(r.categoryId) ?? "").toLowerCase()
      : sort.key === "method" ? methodOf(r).toLowerCase()
      : r.date;
    return current.filter(hit).sort((a, b) => {
      const x = val(a), y = val(b);
      const c = x < y ? -1 : x > y ? 1 : 0;
      return sort.desc ? -c : c;
    });
  }, [current, q, sort, names]);

  async function change(r: ReportRow, categoryId: string) {
    const before = cats[r.id];
    setCats((s) => ({ ...s, [r.id]: categoryId }));
    const res = await setCategoryAction(r.id, categoryId);
    if (res.ok) toast.show(`${r.merchant} is ${names.get(categoryId)} from now on`);
    else {
      setCats((s) => ({ ...s, [r.id]: before ?? r.categoryId }));
      toast.show(res.error);
    }
  }

  function download() {
    const blob = new Blob(["\uFEFF" + reportCsv(shown, categories)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const head = (key: SortKey, label: string, cls?: string) => (
    <th className={cls} aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : undefined}>
      <button type="button" onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key === "amount" || key === "date" }))}>
        {label}
        {sort.key === key ? (sort.desc ? " ↓" : " ↑") : ""}
      </button>
    </th>
  );

  return (
    <div className="rtable">
      <div className="rtools">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search shop, category, card…" aria-label="Search this month" />
        <button type="button" className="ghost" onClick={download} disabled={shown.length === 0}>
          Download CSV
        </button>
      </div>
      <p className="sub">{shown.length === rows.length ? `${rows.length} purchases` : `${shown.length} of ${rows.length} purchases`}</p>
      <div className="rscroll">
        <table>
          <thead>
            <tr>
              {head("date", "Date")}
              {head("merchant", "Shop")}
              {head("amount", "Amount", "num")}
              {head("category", "Category")}
              {head("method", "Paid with")}
              <th>Email</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id}>
                <td className="dt">{formatDayMon(r.date)}</td>
                <td>
                  <Link href={`/?tx=${r.id}&from=${encodeURIComponent(from)}`}>{r.merchant || "Unknown"}</Link>
                  {(r.status === "refunded" || r.countedPaise === 0) && <span className="tag">zero-net</span>}
                  {r.status === "active" && r.countedPaise > 0 && r.countedPaise < r.amountPaise && <span className="tag">part refunded</span>}
                  {r.hasAlert === false && <span className="tag">unconfirmed</span>}
                  {r.needsCheck && <span className="tag red">unclear</span>}
                </td>
                <td className="num">{formatINR(r.amountPaise)}</td>
                <td>
                  <select value={r.categoryId} onChange={(e) => change(r, e.target.value)} aria-label={`Category for ${r.merchant}`}>
                    {spendCats.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </td>
                <td className="pm">{methodOf(r)}</td>
                <td>{r.gmailId ? <a href={gmailLink(r.gmailId)} target="_blank" rel="noreferrer">Open</a> : <span className="sub">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
