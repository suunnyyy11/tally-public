import type { SupabaseClient } from "@supabase/supabase-js";
import { upsertDetected } from "../data/subscriptions";
import { addDays, lastCompleteMonths, monthKey } from "../money/dates";
import type { Month } from "../money/types";
import { monthlyRecap, weeklyRecap, type RecapData } from "../recap/build";
import type { RecapWriter } from "../recap/writer";
import { detectSubscriptions, type Hint } from "../subs/detect";
import { fetchAll, loadSuggestionInputs, loadTxHistory } from "../suggest/inputs";
import { buildSuggestions, pickNotifications, type NotificationKind, type Suggestion } from "../suggest/rules";

export type DailyDeps = {
  admin: SupabaseClient;
  userId: string;
  /** IST date, YYYY-MM-DD (toISTDate(new Date()) in production). */
  today: string;
  writer: RecapWriter;
  /** Clock used for notification timestamps; defaults to the real one. */
  now?: () => Date;
};

export type DailyResult = { subs: number; notified: number; recaps: number };

const SENT_KEYS_DAYS = 400;
const EXEMPT_KINDS: NotificationKind[] = ["renewal", "trial", "recap", "gmail", "ai"];
const WEEKS_BACK = 4;
const MONTHS_BACK = 3;
const MIN_PRIOR = 2;
/** Catch-up after missed runs: weekly recaps for up to this many completed weeks, monthly for this many months. */
const CATCHUP_WEEKS = 8;
const CATCHUP_MONTHS = 3;

const istStart = (date: string) => new Date(`${date}T00:00:00+05:30`).toISOString();

const WEEK_DONE_HOUR_IST = 20;

/**
 * Monday of the most recent complete week. The current week counts only on Sunday from 20:00 IST
 * (late Sunday transactions are rare after that); otherwise it is the previous week, which also
 * catches up a missed run on any later day. The Stage 4 pg_cron should run at about 21:00 IST.
 */
export function lastCompleteWeekStart(today: string, istHour: number): string {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  const thisMonday = addDays(today, -((dow + 6) % 7));
  return dow === 0 && istHour >= WEEK_DONE_HOUR_IST ? thisMonday : addDays(thisMonday, -7);
}

const istHourFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" });
const istHourOf = (d: Date) => Number(istHourFormat.format(d));

function monthRange(m: Month): { start: string; end: string } {
  const start = `${monthKey(m)}-01`;
  const next = m.month === 12 ? { year: m.year + 1, month: 1 } : { year: m.year, month: m.month + 1 };
  return { start, end: addDays(`${monthKey(next)}-01`, -1) };
}

function usualOf(totals: number[]): number | null {
  if (totals.length < MIN_PRIOR) return null;
  const avg = totals.reduce((s, v) => s + v, 0) / totals.length;
  return Math.round(avg / 100) * 100;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toHint(h: any): Hint | null {
  if (!h || typeof h !== "object" || typeof h.merchantKey !== "string" || typeof h.amountPaise !== "number") return null;
  return {
    merchantKey: h.merchantKey,
    merchant: typeof h.merchant === "string" ? h.merchant : h.merchantKey,
    amountPaise: h.amountPaise,
    cycle: h.cycle === "monthly" || h.cycle === "yearly" ? h.cycle : "none",
    nextRenewal: typeof h.nextRenewal === "string" ? h.nextRenewal : null,
    trialEnds: typeof h.trialEnds === "string" ? h.trialEnds : null,
  };
}

/**
 * Inserts notifications, on conflict (user_id, dedupe_key) do nothing, and returns how many were new.
 * Suggestion-type ones carry notify_day, so the database itself allows one per user per day; a
 * concurrent run that loses that race gets 23505 and counts as zero.
 */
async function insertNotifications(
  admin: SupabaseClient,
  userId: string,
  createdAt: string,
  today: string,
  items: Pick<Suggestion, "kind" | "dedupeKey" | "title" | "body" | "href">[],
): Promise<number> {
  const row = (s: (typeof items)[number]) => ({
    user_id: userId, kind: s.kind, title: s.title, body: s.body, href: s.href, dedupe_key: s.dedupeKey, created_at: createdAt,
    notify_day: EXEMPT_KINDS.includes(s.kind) ? null : today,
  });
  const opts = { onConflict: "user_id,dedupe_key", ignoreDuplicates: true } as const;
  let added = 0;
  const exempt = items.filter((s) => EXEMPT_KINDS.includes(s.kind));
  if (exempt.length > 0) {
    const { data, error } = await admin.from("notifications").upsert(exempt.map(row), opts).select("id");
    if (error) throw error;
    added += data?.length ?? 0;
  }
  for (const s of items.filter((i) => !EXEMPT_KINDS.includes(i.kind))) {
    const { data, error } = await admin.from("notifications").upsert(row(s), opts).select("id");
    if (error && error.code !== "23505") throw error;
    added += data?.length ?? 0;
  }
  return added;
}

function recapNotice(period: string, start: string, wording: string, id: string) {
  return {
    kind: "recap" as const,
    dedupeKey: `recap:${period}:${start}`,
    title: period === "week" ? "Your weekly recap is ready" : "Your monthly recap is ready",
    body: wording,
    href: `/history/${id}`,
  };
}

/**
 * Service-role. Everything the app does for one user once a day: subscription detection, suggestion
 * notifications (at most one non-exempt a day), the Gmail-expired notice and the weekly/monthly recaps (catching up missed weeks and months).
 * Idempotent: running it again on the same day creates nothing new.
 */
export async function runDailyJobs(deps: DailyDeps): Promise<DailyResult> {
  const { admin, userId, today, writer } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const nowIso = now.toISOString();
  const result: DailyResult = { subs: 0, notified: 0, recaps: 0 };

  const { data: conn, error: connErr } = await admin.from("gmail_connections").select("status, connected_at").eq("user_id", userId).maybeSingle();
  if (connErr) throw connErr;
  if (conn?.status === "expired") {
    result.notified += await insertNotifications(admin, userId, nowIso, today, [{
      kind: "gmail",
      dedupeKey: `gmail:expired:${conn.connected_at}`,
      title: "Gmail disconnected",
      body: "Tally lost access to your Gmail, so new emails are not being read. Reconnect to catch up.",
      href: "/settings",
    }]);
  }

  const history = await loadTxHistory(admin, userId, today);
  const { txs, firstDate } = history;
  if (txs.length === 0) return result; // nothing to detect, suggest or recap yet

  const hintRows = await fetchAll<{ hint: unknown }>((from, to) =>
    admin.from("processed_emails").select("hint").eq("user_id", userId).eq("status", "hint").order("created_at").order("id").range(from, to),
  );
  const hints = hintRows.map((r) => toHint(r.hint)).filter((h): h is Hint => h !== null);

  // 1. Subscriptions.
  // Payments to people (rent, a friend) repeat monthly but are not subscriptions. Hints are unaffected.
  const { data: catRows, error: catErr } = await admin.from("categories").select("id").eq("user_id", userId).eq("name", "People");
  if (catErr) throw catErr;
  const peopleIds = new Set((catRows ?? []).map((c) => c.id as string));
  const detected = detectSubscriptions(txs.filter((t) => !peopleIds.has(t.categoryId)), hints, today);
  await upsertDetected(admin, userId, detected);
  result.subs = detected.length;

  // 2. Suggestions and the Gmail notice.
  const inputs = await loadSuggestionInputs(admin, userId, today, { history });
  const { subs, categories } = inputs;

  const sentRows = await fetchAll<{ dedupe_key: string }>((from, to) =>
    admin.from("notifications").select("dedupe_key").eq("user_id", userId)
      .gte("created_at", istStart(addDays(today, -SENT_KEYS_DAYS))).order("created_at").order("id").range(from, to),
  );
  const sentKeys = new Set(sentRows.map((r) => r.dedupe_key));

  const { count: sentToday, error: countErr } = await admin.from("notifications").select("id", { count: "exact", head: true })
    .eq("user_id", userId).eq("notify_day", today);
  if (countErr) throw countErr;

  const suggestions = buildSuggestions(inputs);
  const picked = pickNotifications(suggestions, sentToday ?? 0, sentKeys);
  result.notified += await insertNotifications(admin, userId, nowIso, today, picked);

  // 3. Recaps: every missing completed week (up to 8 back) and month (up to 3 back), oldest first, only for
  // periods that end on or after the user's first transaction. Only the latest of each gets a notice.
  const latestWeek = lastCompleteWeekStart(today, istHourOf(now));
  const weekStarts = Array.from({ length: CATCHUP_WEEKS }, (_, i) => addDays(latestWeek, -7 * i));
  const months = lastCompleteMonths(today, CATCHUP_MONTHS);
  const latestMonthStart = monthRange(months[0]).start;
  const { data: have, error: haveErr } = await admin.from("recaps").select("id, period, period_start, wording").eq("user_id", userId)
    .in("period_start", [...weekStarts, ...months.map((m) => monthRange(m).start)]);
  if (haveErr) throw haveErr;
  const exists = (period: string, start: string) => (have ?? []).some((r) => r.period === period && r.period_start === start);
  const started = (end: string) => firstDate !== null && firstDate <= end; // no recap for time before the user's first transaction
  const isLatest = (period: string, start: string) => (period === "week" ? start === latestWeek : start === latestMonthStart);

  // A recap written by an earlier run whose notice never landed: try again, the dedupe key makes it safe.
  for (const r of (have ?? []).filter((x) => isLatest(x.period, x.period_start))) {
    result.notified += await insertNotifications(admin, userId, nowIso, today, [recapNotice(r.period, r.period_start, r.wording, r.id)]);
  }

  type Plan = { period: "week" | "month"; start: string; end: string; data: () => RecapData };
  const plans: Plan[] = [];
  for (const ws of [...weekStarts].reverse()) {
    if (exists("week", ws) || !started(addDays(ws, 6))) continue;
    plans.push({
      period: "week", start: ws, end: addDays(ws, 6),
      data: () => {
        const priors = Array.from({ length: WEEKS_BACK }, (_, i) => addDays(ws, -7 * (i + 1))).filter((s) => firstDate !== null && s >= firstDate);
        const usual = usualOf(priors.map((s) => weeklyRecap(txs, categories, subs, s, null).totalPaise));
        return weeklyRecap(txs, categories, subs, ws, usual);
      },
    });
  }
  for (const month of [...months].reverse()) {
    const mr = monthRange(month);
    if (exists("month", mr.start) || !started(mr.end)) continue;
    plans.push({
      period: "month", start: mr.start, end: mr.end,
      data: () => {
        const priors = lastCompleteMonths(mr.start, MONTHS_BACK).filter((m) => firstDate !== null && `${monthKey(m)}-01` >= firstDate);
        const usual = usualOf(priors.map((m) => monthlyRecap(txs, categories, subs, m, null).totalPaise));
        return monthlyRecap(txs, categories, subs, month, usual);
      },
    });
  }
  for (const p of plans) {
    const data = p.data();
    const wording = await writer.write(data, today);
    const model = writer.lastModel?.() ?? null;
    const { data: ins, error } = await admin.from("recaps")
      .upsert({ user_id: userId, period: p.period, period_start: p.start, period_end: p.end, data, wording, model },
        { onConflict: "user_id,period,period_start", ignoreDuplicates: true })
      .select("id");
    if (error) throw error;
    if (!ins || ins.length === 0) continue; // a concurrent run wrote it first
    result.recaps += 1;
    if (isLatest(p.period, p.start)) {
      result.notified += await insertNotifications(admin, userId, nowIso, today, [recapNotice(p.period, p.start, wording, ins[0].id)]);
    }
  }

  return result;
}
