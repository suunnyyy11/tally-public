import Link from "next/link";
import { Block } from "@/components/Block";
import { BudgetInput } from "@/components/BudgetInput";
import { Meter } from "@/components/Meter";
import { SuggestBudgets } from "@/components/SuggestBudgets";
import { listBudgets, suggestionsFromHistory } from "@/lib/data/budgets";
import { listCategories } from "@/lib/data/categories";
import { firstTransactionDate, listTransactions } from "@/lib/data/transactions";
import { budgetStatus } from "@/lib/money/budget";
import { lastCompleteMonths, monthKey, monthOf, todayIST } from "@/lib/money/dates";
import { formatINR } from "@/lib/money/format";
import { spentByCategory } from "@/lib/money/totals";
import { usualCategoryByDay } from "@/lib/money/usual";
import { createServerSupabase } from "@/lib/supabase/server";

export default async function BudgetsPage() {
  const sb = await createServerSupabase();
  const today = todayIST();
  const month = monthOf(today);
  const day = Number(today.slice(8, 10));
  const from = `${monthKey(lastCompleteMonths(today, 3)[2])}-01`;

  const [txs, categories, budgets, firstDate] = await Promise.all([
    listTransactions(sb, from, today),
    listCategories(sb),
    listBudgets(sb),
    firstTransactionDate(sb),
  ]);

  const spendCats = categories.filter((c) => c.kind === "spend");
  const spendIds = new Set(spendCats.map((c) => c.id));
  const budgetByCat = new Map(budgets.map((b) => [b.categoryId, b.monthlyPaise]));
  const budgeted = budgets.filter((b) => b.monthlyPaise > 0 && spendIds.has(b.categoryId));
  const total = budgeted.reduce((s, b) => s + b.monthlyPaise, 0);

  const spent = spentByCategory(txs, month);
  const usualByCat = usualCategoryByDay(txs, today, day, firstDate);
  const suggestions = Object.entries(suggestionsFromHistory(txs, today, firstDate, spendIds));
  const offerSuggestions = budgets.length === 0 && suggestions.length > 0;

  return (
    <div className="band bento">
      <Block span={12} tone="ink">
        <p className="lab">Monthly budgets</p>
        {budgeted.length > 0 ? (
          <>
            <h1>{formatINR(total)} a month</h1>
            <p className="lab" style={{ marginTop: 10 }}>
              {budgeted.length} {budgeted.length === 1 ? "category" : "categories"} budgeted
            </p>
          </>
        ) : (
          <h1>No budgets yet</h1>
        )}
        {offerSuggestions && (
          <>
            <p className="lab" style={{ marginTop: 10 }}>
              Based on your usual monthly spending, plus a little room.
            </p>
            <SuggestBudgets />
          </>
        )}
        <p style={{ margin: "14px 0 0" }}>
          <Link href="/categories" className="lnk">
            Manage categories
          </Link>
        </p>
      </Block>
      {spendCats.map((c) => {
        const bud = budgetByCat.get(c.id) ?? 0;
        const s = spent[c.id] ?? 0;
        const usual = usualByCat?.[c.id] ?? null;
        const st = budgetStatus(s, bud);
        return (
          <Block key={c.id} span={6} className="bud">
            <div className="bh">
              <h2 id={`bud-${c.id}`}>{c.name}</h2>
              <BudgetInput key={`${c.id}:${bud}`} categoryId={c.id} name={c.name} rupees={bud > 0 ? bud / 100 : null} />
            </div>
            {bud > 0 && <Meter spentPaise={s} budgetPaise={bud} usualPaise={usual ?? undefined} />}
            <div className="num">{formatINR(s)} spent</div>
            <p className="sub">
              {bud > 0 && (
                <>
                  {st.over ? (
                    <span className="flag">{formatINR(s - bud)} over</span>
                  ) : (
                    <span>{formatINR(st.leftPaise)} left</span>
                  )}
                  {usual != null && " · "}
                </>
              )}
              {usual != null && <span>usual by today {formatINR(usual)}</span>}
            </p>
          </Block>
        );
      })}
    </div>
  );
}
