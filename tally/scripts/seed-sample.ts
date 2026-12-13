/**
 * Creates (or recreates) the sample user demo@tally.test with 1 Jul 2026 to today of data, then runs the
 * real Stage 2-3 pipeline on it (fixture emails, one SMS, the daily job for the last 5 Sundays and month
 * starts) so every screen has something to show. Running it again deletes the user first, so it never duplicates.
 * LOCAL SUPABASE ONLY: it deletes a user, so it refuses to run against any other host.
 * Run with: npm run seed:sample
 */
import { createClient } from "@supabase/supabase-js";
import { suggestedBudgets } from "../src/lib/data/budgets";
import { CONSENT_VERSION } from "../src/lib/consent";
import { merchantKey } from "../src/lib/merchant";
import { addDays, todayIST } from "../src/lib/money/dates";
import type { Tx } from "../src/lib/money/types";
import { usualMonthlyByCategory } from "../src/lib/money/usual";
import { logDemoSms, renewalEmail, runDemoDailyJobs, syncFixtures, trialEmail } from "./lib/demo-pipeline";

const EMAIL = "demo@tally.test";
const START = "2026-07-01";

process.loadEnvFile(".env.local");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
let host = "";
try {
  host = new URL(url).hostname;
} catch {
  /* handled below */
}
if (host !== "127.0.0.1" && host !== "localhost") {
  console.error(`Refusing to run: NEXT_PUBLIC_SUPABASE_URL host is "${host || url}". This script deletes a user and only runs against local Supabase (127.0.0.1 or localhost).`);
  process.exit(1);
}
if (!serviceKey) {
  console.error("Refusing to run: SUPABASE_SERVICE_ROLE_KEY is missing from .env.local.");
  process.exit(1);
}

// Seeded PRNG so every run produces the same data.
let seed = 20261209;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)];
const rupees = (lo: number, hi: number) => Math.round(lo + rnd() * (hi - lo));

type Row = {
  occurred_on: string;
  amount_paise: number;
  counted_paise: number;
  kind: "spend" | "income" | "transfer" | "refund";
  status: "active" | "refunded";
  merchant: string;
  category: string;
  source: "email" | "quick";
  needs_check: boolean;
  note: string | null;
};

// [merchant, min rupees, max rupees, source]
type M = [string, number, number, "email" | "quick"];
const MERCH: Record<string, M[]> = {
  "Food delivery": [["Swiggy", 180, 650, "email"], ["Zomato", 200, 720, "email"]],
  Groceries: [["Blinkit", 150, 900, "email"], ["Zepto", 120, 800, "email"], ["BigBasket", 900, 2400, "email"]],
  Transport: [["Uber", 120, 450, "email"], ["Ola", 100, 380, "email"], ["Rapido", 40, 120, "quick"], ["Indian Oil", 500, 1500, "email"]],
  Shopping: [["Amazon", 300, 2500, "email"], ["Myntra", 600, 2200, "email"], ["Flipkart", 400, 3000, "email"]],
  "Going out": [["BookMyShow", 250, 900, "email"], ["PVR Cinemas", 300, 800, "email"], ["Third Wave Coffee", 180, 450, "email"]],
  People: [["UPI to Ravi K", 100, 800, "quick"], ["UPI to Meera", 200, 1500, "quick"]],
  Other: [["MedPlus", 150, 700, "email"], ["UPI to chai stall", 20, 60, "quick"]],
};
const WEIGHTS: [string, number][] = [
  ["Food delivery", 0.24], ["Groceries", 0.2], ["Transport", 0.22], ["Shopping", 0.1], ["Going out", 0.12], ["People", 0.08], ["Other", 0.06],
];
const SUBS: [string, number, number][] = [
  ["Netflix", 649, 12], ["Spotify", 139, 15], ["JioHotstar", 299, 18], ["YouTube Premium", 149, 20], ["iCloud+", 75, 22], ["Cult.fit", 1499, 28], ["Google One", 130, 4],
];

function generate(today: string): Row[] {
  const rows: Row[] = [];
  const spend = (date: string, merchant: string, category: string, rupeeAmt: number, source: "email" | "quick", extra: Partial<Row> = {}) =>
    rows.push({
      occurred_on: date, amount_paise: rupeeAmt * 100, counted_paise: rupeeAmt * 100, kind: "spend", status: "active",
      merchant, category, source, needs_check: false, note: null, ...extra,
    });

  for (let date = START; date <= today; date = addDays(date, 1)) {
    const dd = Number(date.slice(8, 10));
    if (dd === 1) {
      rows.push({
        occurred_on: date, amount_paise: 12_000_000, counted_paise: 12_000_000, kind: "income", status: "active",
        merchant: "Salary", category: "Income", source: "email", needs_check: false, note: null,
      });
    }
    if (dd === 3) spend(date, "BESCOM electricity", "Bills", rupees(1100, 1900), "email");
    if (dd === 5) spend(date, "Airtel", "Bills", 599, "email");
    if (dd === 7) spend(date, "ACT Fibernet", "Bills", 999, "email");
    // Spotify went from Rs 139 to Rs 169 on 15 Nov: a price rise that stays "fresh" (charged within 35 days).
    for (const [name, price, day] of SUBS) {
      if (day === dd) spend(date, name, "Subscriptions", name === "Spotify" && date >= "2026-11-01" ? 169 : price, "email");
    }

    // Daily UPI / cash quick adds, as in the mockup.
    if (rnd() < 0.45) {
      spend(date, pick(["UPI to chai stall", "UPI to auto driver", "UPI to Ravi K", "Cash"]), "Other", rupees(20, 200), "quick");
    }
    const n = 1 + Math.floor(rnd() * 3);
    for (let i = 0; i < n; i++) {
      let t = rnd() * WEIGHTS.reduce((a, [, w]) => a + w, 0);
      let cat = "Other";
      for (const [c, w] of WEIGHTS) {
        t -= w;
        if (t <= 0) { cat = c; break; }
      }
      const [m, lo, hi, src] = pick(MERCH[cat]);
      // Email-sourced merchants are occasionally entered by hand, so quick adds are about 40% of rows.
      spend(date, m, cat, rupees(lo, hi), src === "email" && rnd() < 0.2 ? "quick" : src);
    }
  }

  const within = (d: string) => d >= START && d <= today;
  const fixed = (d: string, r: Row) => within(d) && rows.push({ ...r, occurred_on: d });
  // Card bill payments are transfers: money moving between the user's own accounts, not spending.
  for (const [d, rupee] of [["2026-08-10", 18_450], ["2026-09-10", 22_300], ["2026-10-10", 15_900]] as const) {
    fixed(d, {
      occurred_on: d, amount_paise: rupee * 100, counted_paise: 0, kind: "transfer", status: "active",
      merchant: "HDFC credit card bill", category: "Other", source: "email", needs_check: false, note: null,
    });
  }
  // The refunded purchase (Amazon) comes from the fixture emails (order, then refund) through the real sync.
  // A few rows the user should double-check.
  const flagged: [string, string, string, number][] = [
    [addDays(today, -1), "Amazon", "Shopping", 1299],
    ["2026-11-20", "UPI to Anil", "People", 2500],
    ["2026-09-25", "Reliance Smart", "Groceries", 1840],
  ];
  for (const [d, m, c, r] of flagged) if (within(d)) spend(d, m, c, r, "email", { needs_check: true });
  return rows;
}

async function main() {
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const today = todayIST();

  // Delete the existing demo user; the cascade removes its data.
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const found = data.users.find((u) => u.email === EMAIL);
    if (found) {
      const del = await admin.auth.admin.deleteUser(found.id);
      if (del.error) throw del.error;
      break;
    }
    if (data.users.length < 200) break;
  }

  const created = await admin.auth.admin.createUser({ email: EMAIL, email_confirm: true });
  if (created.error || !created.data.user) throw created.error ?? new Error("createUser returned no user");
  const userId = created.data.user.id;
  // The demo user has already agreed to the privacy page, so Gmail and SMS setup are not blocked for it.
  const consent = await admin.from("user_consents").insert({ user_id: userId, version: CONSENT_VERSION });
  if (consent.error) throw consent.error;

  const { data: cats, error: catErr } = await admin.from("categories").select("id, name").eq("user_id", userId);
  if (catErr) throw catErr;
  const idByName = new Map((cats ?? []).map((c) => [c.name as string, c.id as string]));
  const catId = (name: string) => {
    const id = idByName.get(name);
    if (!id) throw new Error(`Seeded category missing: ${name}`);
    return id;
  };

  const rows = generate(today);
  const inserts = rows.map(({ category, merchant, ...r }) => ({
    ...r, user_id: userId, merchant, merchant_key: merchantKey(merchant), category_id: catId(category),
  }));
  for (let i = 0; i < inserts.length; i += 500) {
    const { error } = await admin.from("transactions").insert(inserts.slice(i, i + 500));
    if (error) throw error;
  }

  // Budgets from usual monthly spend over the months before this one (IST).
  const txs: Tx[] = rows.map((r, i) => ({
    id: String(i), date: r.occurred_on, amountPaise: r.amount_paise, countedPaise: r.counted_paise, kind: r.kind,
    status: r.status, merchant: r.merchant, categoryId: catId(r.category), source: r.source, needsCheck: r.needs_check, note: r.note,
  }));
  const budgets = suggestedBudgets(usualMonthlyByCategory(txs, today));
  const budgetRows = Object.entries(budgets).map(([category_id, monthly_paise]) => ({ user_id: userId, category_id, monthly_paise }));
  if (budgetRows.length) {
    const { error } = await admin.from("budgets").insert(budgetRows);
    if (error) throw error;
  }

  // Stage 2-3: the real pipeline. Subscription-renewal fixtures are left out; the Netflix email below lands
  // on the seeded Netflix charge instead, so it links to it rather than adding a second charge.
  const lastNetflix = rows.filter((r) => r.merchant === "Netflix").map((r) => r.occurred_on).sort().pop();
  const extras = [trialEmail("demo-notion-trial", "Notion", 800, addDays(today, -1), addDays(today, 3))];
  if (lastNetflix) extras.push(renewalEmail("demo-netflix-renewal", "Netflix", "Netflix", 649, lastNetflix));
  const sync = await syncFixtures(admin, userId, EMAIL, today, { exclude: ["fx-0014", "fx-0015", "fx-0019"], extras });
  const sms = await logDemoSms(admin, userId, today);
  const daily = await runDemoDailyJobs(admin, userId, START, today);

  // Spotify is the subscription the user has confirmed; older notifications are already read.
  const conf = await admin.from("subscriptions").update({ status: "confirmed" }).eq("user_id", userId).eq("merchant_key", "spotify");
  if (conf.error) throw conf.error;
  const stale = await admin.from("notifications").update({ read_at: new Date().toISOString() })
    .eq("user_id", userId).is("read_at", null).lt("created_at", new Date(`${addDays(today, -2)}T00:00:00+05:30`).toISOString());
  if (stale.error) throw stale.error;

  const quick = rows.filter((r) => r.kind === "spend" && r.source === "quick").length;
  const spends = rows.filter((r) => r.kind === "spend").length;
  console.log(`Seeded ${EMAIL}: ${rows.length} transactions (${Math.round((quick / spends) * 100)}% of spends quick-added), ${budgetRows.length} budgets, ${START} to ${today}.`);
  console.log(`Pipeline: ${sync.count} fixture emails synced (${sync.result.added} added, ${sync.result.linked} linked, ${sync.result.flagged} flagged), SMS ${sms}, daily job run on ${daily.length} days.`);
}

main().catch((e) => {
  console.error("Seeding failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
