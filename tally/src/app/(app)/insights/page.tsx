import { Block } from "@/components/Block";
import { CategoryBars } from "@/components/CategoryBars";
import { Heatmap } from "@/components/Heatmap";
import { SpendDonut } from "@/components/SpendDonut";
import { InOutBars } from "@/components/InOutBars";
import { TxList } from "@/components/TxList";
import { listBudgets } from "@/lib/data/budgets";
import { listCategories } from "@/lib/data/categories";
import { firstTransactionDate, listTransactions } from "@/lib/data/transactions";
import {
  MONTHS_LONG,
  MONTHS_SHORT,
  formatDayMon,
  lastCompleteMonths,
  monthKey,
  monthOf,
  todayIST,
} from "@/lib/money/dates";
import { formatINR } from "@/lib/money/format";
import { dailyTotals, headlineFinding, lastMonthSummary, monthlyInOut, topMerchants } from "@/lib/money/insights";
import { countsAsSpending, spentByCategory } from "@/lib/money/totals";
import { usualCategoryByDay } from "@/lib/money/usual";
import { createServerSupabase } from "@/lib/supabase/server";
import { Empty } from "@/components/Empty";

const HEAT_DAYS = 91;

export default async function InsightsPage({ searchParams }: { searchParams: Promise<{ day?: string | string[] }> }) {
  const { day: dayParam } = await searchParams;
  const sb = await createServerSupabase();
  const today = todayIST();
  const month = monthOf(today);
  const day = Number(today.slice(8, 10));
  const completed = lastCompleteMonths(today, 6);
  const from = `${monthKey(completed[5])}-01`;

  const [txs, categories, budgets, firstDate] = await Promise.all([
    listTransactions(sb, from, today),
    listCategories(sb),
    listBudgets(sb),
    firstTransactionDate(sb),
  ]);

  const spentCat = spentByCategory(txs, month);
  const usualCat = usualCategoryByDay(txs, today, day, firstDate);
  const budgetByCat = Object.fromEntries(budgets.map((b) => [b.categoryId, b.monthlyPaise]));

  const headline = headlineFinding(spentCat, usualCat, categories);

  const days = dailyTotals(txs, today, HEAT_DAYS);
  const picked =
    typeof dayParam === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dayParam) && days.some((d) => d.date === dayParam)
      ? dayParam
      : null;
  const pickedTxs = picked ? txs.filter((t) => t.date === picked && countsAsSpending(t)) : [];

  // This month and the five before it, newest first, for the donut's month filter.
  const donutMonths = [month, ...completed.slice(0, 5)].map((m) => ({
    key: monthKey(m),
    label: `${MONTHS_SHORT[m.month - 1]}${m.year !== month.year ? ` ${m.year}` : ""}`,
    spent: spentByCategory(txs, m),
  }));

  const inOut = monthlyInOut(txs, [...completed.slice(0, 5).reverse(), month]);
  const merchants = topMerchants(txs, month, 6);
  const lastMonth = completed[0];
  const recap = lastMonthSummary(txs, lastMonth);
  const lastName = MONTHS_LONG[lastMonth.month - 1];

  return (
    <div className="band bento">
      <Block span={12} tone={headline.alert ? "red" : undefined}>
        <p className="lab">{MONTHS_LONG[month.month - 1]} so far</p>
        <h1>{headline.text}</h1>
      </Block>
      <Block span={6}>
        <h2>Every day, last 13 weeks</h2>
        <Heatmap days={days} picked={picked} />
        <div id="dayList">
          {picked &&
            (pickedTxs.length > 0 ? (
              <TxList txs={pickedTxs} categories={categories} today={today} txHref={(id) => `/?tx=${id}&from=${encodeURIComponent(`/insights?day=${picked}`)}`} />
            ) : (
              <Empty>Nothing spent on {formatDayMon(picked)}</Empty>
            ))}
        </div>
      </Block>
      <Block span={6} className="cats">
        <h2>Categories: spent, budget and usual by today</h2>
        <CategoryBars categories={categories} spent={spentCat} budgets={budgetByCat} usual={usualCat} />
      </Block>
      <Block span={12}>
        <h2>Where the money went</h2>
        <SpendDonut months={donutMonths} categories={categories} />
      </Block>
      <Block span={4} className="bars">
        <h2>Money in vs out</h2>
        <InOutBars rows={inOut} />
        <p className="sub">
          {MONTHS_LONG[month.month - 1]} is {day} {day === 1 ? "day" : "days"} in.
        </p>
      </Block>
      <Block span={4}>
        <h2>Top merchants this month</h2>
        {merchants.length > 0 ? (
          <ul className="list">
            {merchants.map((m) => (
              <li className="row" key={m.merchant}>
                <span className="mono">{(m.merchant.replace("UPI to ", "")[0] ?? "?").toUpperCase()}</span>
                <span className="nm">{m.merchant}</span>
                <span className="amt">{formatINR(m.paise)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No spending yet this month.</Empty>
        )}
      </Block>
      <Block span={4} tone="ink">
        <h2>{lastName} in short</h2>
        {recap ? (
          <>
            <p className="lab">Spent</p>
            <p className="num">{formatINR(recap.spentPaise)}</p>
            <p className="lab">Biggest day</p>
            <p className="num">
              {formatDayMon(recap.biggestDay.date)} · {formatINR(recap.biggestDay.paise)}
            </p>
            <p className="lab">Most visited</p>
            <p className="num">
              {recap.mostVisited.merchant} × {recap.mostVisited.count}
            </p>
            <p className="lab">Logged without typing</p>
            <p className="num" style={{ margin: 0 }}>{recap.autoPct}%</p>
          </>
        ) : (
          <p className="lab">No spending logged last month</p>
        )}
      </Block>
    </div>
  );
}

