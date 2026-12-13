import { Meter } from "./Meter";
import { formatINR } from "@/lib/money/format";
import type { Category } from "@/lib/money/types";
import { Empty } from "@/components/Empty";

export function CategoryBars({
  categories,
  spent,
  budgets,
  usual,
}: {
  categories: Category[];
  spent: Record<string, number>;
  budgets: Record<string, number>;
  usual: Record<string, number> | null;
}) {
  const rows = categories
    .filter((c) => c.kind === "spend")
    .map((c) => ({ c, s: spent[c.id] ?? 0, b: budgets[c.id] ?? 0, u: usual?.[c.id] }))
    .filter((r) => r.s > 0 || r.b > 0);
  if (rows.length === 0) return <Empty>Nothing spent yet this month.</Empty>;
  return (
    <div>
      {rows.map(({ c, s, b, u }) => (
        <div className="crow" key={c.id}>
          <span className="nm">{c.name}</span>
          {b > 0 ? <Meter spentPaise={s} budgetPaise={b} usualPaise={u} /> : <div className="meter" aria-hidden="true" />}
          <span className="amt">
            <span className={b > 0 && s > b ? "flag" : undefined}>{formatINR(s)}</span>
            <span className="sub"> / {b > 0 ? formatINR(b) : "no budget"}</span>
          </span>
        </div>
      ))}
    </div>
  );
}
