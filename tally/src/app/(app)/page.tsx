import { redirect } from "next/navigation";
import { Block } from "@/components/Block";
import { GmailBlock } from "@/components/GmailBlock";
import { Meter } from "@/components/Meter";
import { PaceChart } from "@/components/PaceChart";
import { TxDetailSheet } from "@/components/TxDetailSheet";
import { TxList } from "@/components/TxList";
import { safeFrom } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { listBudgets } from "@/lib/data/budgets";
import { listCategories } from "@/lib/data/categories";
import { getGmailStatus } from "@/lib/data/gmail";
import {
  firstTransactionDate,
  getRefundRows,
  getTransaction,
  getTransactionEmails,
  listTransactions,
} from "@/lib/data/transactions";
import { formatINR } from "@/lib/money/format";
import {
  MONTHS_LONG,
  addDays,
  daysLeftInclusive,
  formatDayMon,
  formatWeekdayDayMon,
  lastCompleteMonths,
  monthKey,
  monthOf,
  todayIST,
} from "@/lib/money/dates";
import { safeToSpend } from "@/lib/money/budget";
import { countsAsSpending, cumulativeByDay, spentInMonth } from "@/lib/money/totals";
import { usualByDay } from "@/lib/money/usual";
import { WorthALook } from "@/components/SuggestionCard";
import { dismissedDedupeKeys } from "@/lib/data/notifications";
import { upcomingRenewals } from "@/lib/subs/view";
import { emptySuggestionInputs, loadSuggestionInputs } from "@/lib/suggest/inputs";
import { buildSuggestions } from "@/lib/suggest/rules";
import { cleanLabel } from "@/lib/text";
import { Mascot } from "@/components/Mascot";
import { CountUp } from "@/components/CountUp";
import { Celebration } from "@/components/Celebration";
import { heroMood, lastMonthWin } from "@/lib/money/mascot";

export default async function HomePage({ searchParams }: { searchParams: Promise<{ tx?: string | string[]; from?: string | string[] }> }) {
  const { tx: txParam, from: fromParam } = await searchParams;
  const from_ = safeFrom(fromParam);
  const txId = typeof txParam === "string" ? txParam : null;
  const sb = await createServerSupabase();
  const { data: auth } = await sb.auth.getUser();
  if (!auth.user) redirect("/login");
  const today = todayIST();
  const month = monthOf(today);
  const day = Number(today.slice(8, 10));
  const from = `${monthKey(lastCompleteMonths(today, 3)[2])}-01`;

  const [txs, categories, budgets, openTx, firstDate, gmail, inputs, dismissedKeys] = await Promise.all([
    listTransactions(sb, from, today),
    listCategories(sb),
    listBudgets(sb),
    txId ? getTransaction(sb, txId) : Promise.resolve(null),
    firstTransactionDate(sb),
    getGmailStatus(sb),
    loadSuggestionInputs(sb, auth.user.id, today).catch((e) => {
      // Only "Worth a look" and "Coming up" degrade; the rest of Home still renders.
      console.error("suggestion inputs failed", e);
      return emptySuggestionInputs(today);
    }),
    dismissedDedupeKeys(sb).catch(() => new Set<string>()),
  ]);
  const [openEmails, openRefunds] = openTx
    ? await Promise.all([getTransactionEmails(sb, openTx.id), getRefundRows(sb, openTx.id)])
    : [[], []];

  const spendIds = new Set(categories.filter((c) => c.kind === "spend").map((c) => c.id));
  const rawBudget = budgets.filter((b) => spendIds.has(b.categoryId)).reduce((s, b) => s + b.monthlyPaise, 0);
  const budgetTotal = rawBudget > 0 ? rawBudget : null;
  const spent = spentInMonth(txs, month);
  const usual = usualByDay(txs, today, firstDate);
  const usualToday = usual ? usual[day - 1] : null;
  const cumulative = cumulativeByDay(txs, month, day);
  const safe = budgetTotal != null ? safeToSpend({ budgetTotalPaise: budgetTotal, spentPaise: spent, today }) : null;

  const key = monthKey(month);
  const monthTxs = txs.filter((t) => t.date.startsWith(key) && t.status === "active");
  const moneyIn = monthTxs.filter((t) => t.kind === "income").reduce((s, t) => s + t.amountPaise, 0);
  const spendRows = txs.filter((t) => countsAsSpending(t) && t.date.startsWith(key));
  const autoPct =
    spendRows.length > 0
      ? `${Math.round((spendRows.filter((t) => t.source === "email").length / spendRows.length) * 100)}%`
      : "—";

  const weekStart = addDays(today, -6);
  const recent = txs.filter(
    (t) => t.date >= weekStart && t.status === "active" && (t.kind === "spend" || t.kind === "income"),
  );

  // "Worth a look": the suggestions the daily job would pick from (same input builder), computed live and read-only.
  const cards = buildSuggestions(inputs)
    .filter((s) => !dismissedKeys.has(s.dedupeKey))
    .slice(0, 3)
    .map((s) => ({ dedupeKey: s.dedupeKey, title: s.title, body: s.body, href: s.href }));
  const soon = upcomingRenewals(inputs.subs, today, 7);

  const mood = heroMood({ spentPaise: spent, budgetPaise: budgetTotal, usualTodayPaise: usualToday });
  const win = lastMonthWin({
    today,
    budgetPaise: budgetTotal,
    lastMonthSpentPaise: spentInMonth(txs, lastCompleteMonths(today, 1)[0]),
    firstDate,
  });
  const dayLabel = formatDayMon(today);
  const diff = usualToday != null ? spent - usualToday : null;

  return (
    <div className="band bento">
      <GmailBlock gmail={gmail} />
      {win && <Celebration monthKey={win.key} label={win.label} underPaise={win.underPaise} />}
      <Block span={5} className="hero">
        <p className="lab">Safe to spend today</p>
        {safe != null ? (
          <div className="num big"><CountUp paise={safe} /></div>
        ) : (
          <div className="num big" style={{ fontSize: "clamp(36px,4.5vw,56px)" }}>Set a budget</div>
        )}
        <p className="status hero-status">
          <Mascot mood={mood} size={48} />
          <span>
          {diff == null ? (
            "Tally learns your usual pace after your first full month."
          ) : diff > 0 ? (
            <>
              You are <b>{formatINR(diff)} ahead</b> of your usual pace for {dayLabel}.
            </>
          ) : (
            `On track: ${formatINR(-diff)} under your usual pace.`
          )}
          </span>
        </p>
        <div className="mrow">
          <span>{formatINR(spent)} spent</span>
          {budgetTotal != null && <span>of {formatINR(budgetTotal)} budget</span>}
        </div>
        {budgetTotal != null && (
          <>
            <Meter spentPaise={spent} budgetPaise={budgetTotal} usualPaise={usualToday ?? undefined} />
            {usualToday != null && (
              <div className="mrow">
                <span>Grey tick: your usual spend by today</span>
              </div>
            )}
          </>
        )}
      </Block>
      <Block span={7}>
        <p className="lab">This month against your usual pace</p>
        <PaceChart cumulative={cumulative} usual={usual} budgetPaise={budgetTotal} today={today} />
      </Block>
      <Block span={4} className="kpi">
        <p className="lab">Days left</p>
        <div className="num">{daysLeftInclusive(today)}</div>
        <p className="sub">in {MONTHS_LONG[month.month - 1]}</p>
      </Block>
      <Block span={4} className="kpi">
        <p className="lab">Money in</p>
        <div className="num"><CountUp paise={moneyIn} /></div>
        <p className="sub">this month</p>
      </Block>
      <Block span={4} className="kpi">
        <p className="lab">Logged for you</p>
        <div className="num">{autoPct}</div>
        <p className="sub">
          read from email{gmail?.status === "expired" ? " · may be incomplete" : ""}
        </p>
      </Block>
      <WorthALook cards={cards} />
      {soon.length > 0 && (
        <Block span={7}>
          <h2>Coming up</h2>
          <ul className="list soon">
            {soon.map(({ sub, date }) => (
              <li key={sub.id} className="row">
                <span className="clamp">
                  {[cleanLabel(sub.name), formatWeekdayDayMon(date), ...(sub.amountPaise > 0 ? [formatINR(sub.amountPaise)] : [])].join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        </Block>
      )}
      <Block span={7} className="tall">
        <h2>Recent</h2>
        <div id="recent">
          <TxList txs={recent} categories={categories} today={today} emptyMood={gmail?.status === "expired" ? "worried" : "happy"} />
        </div>
      </Block>
      {openTx && <TxDetailSheet key={openTx.id} tx={openTx} categories={categories} emails={openEmails} refunds={openRefunds} from={from_} />}
    </div>
  );
}
