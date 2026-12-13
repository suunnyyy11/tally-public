import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import { lastCompleteWeekStart, runDailyJobs } from "../../src/lib/jobs/daily";
import {
  activeSuggestions, dismissNotification, listNotifications, markAllRead, markRead, unreadCount,
} from "../../src/lib/data/notifications";
import { getRecap, listRecaps } from "../../src/lib/data/recaps";
import { dailyUserIds, newAnthropic, setDailyDepsForTest, type DailyRuntime } from "../../src/lib/ingest/runtime";
import { loadTxHistory } from "../../src/lib/suggest/inputs";
import { GET, POST } from "../../src/app/api/cron/daily/route";
import type { RecapWriter } from "../../src/lib/recap/writer";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const created: string[] = [];
let n = 0;

const writer: RecapWriter = { write: async (d) => `Wording for ${d.period} ${d.start}.` };

async function newUser(): Promise<string> {
  const email = `daily-${run}-${n++}@tally.test`;
  const r = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (r.error) throw r.error;
  created.push(r.data.user.id);
  return r.data.user.id;
}

async function signedIn(userId: string): Promise<SupabaseClient> {
  const { data } = await admin.auth.admin.getUserById(userId);
  const c = createClient(env.url, env.anon, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email: data.user!.email!, password });
  if (error) throw error;
  return c;
}

async function cats(userId: string) {
  const { data, error } = await admin.from("categories").select("id, name, kind").eq("user_id", userId).order("sort");
  if (error) throw error;
  return data!;
}

async function addTx(userId: string, date: string, paise: number, merchant: string, categoryId: string) {
  const { error } = await admin.from("transactions").insert({
    user_id: userId, occurred_on: date, amount_paise: paise, counted_paise: paise, kind: "spend",
    merchant, category_id: categoryId, source: "email",
  });
  if (error) throw error;
}

async function notifs(userId: string) {
  const { data, error } = await admin.from("notifications").select("*").eq("user_id", userId).order("created_at");
  if (error) throw error;
  return data!;
}
async function recaps(userId: string) {
  const { data, error } = await admin.from("recaps").select("*").eq("user_id", userId).order("period_start");
  if (error) throw error;
  return data!;
}

/** Noon IST on the given IST date. */
const at = (date: string, hour = 12) => new Date(`${date}T${String(hour).padStart(2, "0")}:00:00+05:30`);
const daily = (userId: string, today: string, hour = 12) => runDailyJobs({ admin, userId, today, writer, now: () => at(today, hour) });

const NON_EXEMPT = ["price_rise", "overlap", "pace", "budget80", "budget100", "unusual", "double_charge"];

afterAll(async () => {
  for (const id of created) await admin.auth.admin.deleteUser(id);
});

describe("runDailyJobs", () => {
  it("does not detect payments to people (People category) as subscriptions", async () => {
    const u = await newUser();
    const people = (await cats(u)).find((c) => c.name === "People")!;
    const other = (await cats(u)).find((c) => c.name === "Other")!;
    for (const d of ["2026-10-05", "2026-11-05", "2026-12-05"]) await addTx(u, d, 1500000, "UPI to Landlord", people.id);
    for (const d of ["2026-10-07", "2026-11-07", "2026-12-07"]) await addTx(u, d, 49900, "Gym Club", other.id);
    await daily(u, "2026-12-09");
    const { data } = await admin.from("subscriptions").select("merchant_key").eq("user_id", u);
    expect(data!.map((r) => r.merchant_key)).toEqual(["gymclub"]);
  });

  it("loadTxHistory ignores transactions dated after today", async () => {
    const u = await newUser();
    const [food] = await cats(u);
    await addTx(u, "2026-12-05", 10000, "Cafe", food.id);
    await addTx(u, "2026-12-20", 20000, "Cafe", food.id);
    const h = await loadTxHistory(admin, u, "2026-12-09");
    expect(h.txs.map((t) => t.date)).toEqual(["2026-12-05"]);
  });

  it("does nothing, without errors, for a user with no transactions", async () => {
    const u = await newUser();
    expect(await daily(u, "2026-12-13")).toEqual({ subs: 0, notified: 0, recaps: 0 });
    expect(await notifs(u)).toHaveLength(0);
    expect(await recaps(u)).toHaveLength(0);
  });

  it("creates the week that ends on Sunday 13 Dec (7-13 Dec) from 21:00 IST that Sunday", async () => {
    const u = await newUser();
    const [food] = await cats(u);
    await addTx(u, "2026-12-08", 25000, "Cafe", food.id);
    const r = await daily(u, "2026-12-13", 21);
    expect(r.recaps).toBe(1);
    const rows = await recaps(u);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ period: "week", period_start: "2026-12-07", period_end: "2026-12-13" });
    expect(rows[0].wording).toBe("Wording for week 2026-12-07.");
    expect(rows[0].data.totalPaise).toBe(25000);
    const recapNotif = (await notifs(u)).filter((x) => x.kind === "recap");
    expect(recapNotif).toHaveLength(1);
    expect(recapNotif[0]).toMatchObject({ title: "Your weekly recap is ready", href: `/history/${rows[0].id}` });
  });

  it("on Wednesday 9 Dec creates the week 30 Nov-6 Dec, not 7-13 Dec (catches up a missed Monday)", async () => {
    const u = await newUser();
    const [food] = await cats(u);
    await addTx(u, "2026-12-02", 25000, "Cafe", food.id);
    await daily(u, "2026-12-09");
    const rows = await recaps(u);
    expect(rows.map((x) => [x.period, x.period_start, x.period_end])).toEqual([["week", "2026-11-30", "2026-12-06"]]);
  });

  it("on 1 Dec creates the November monthly recap", async () => {
    const u = await newUser();
    const [food] = await cats(u);
    await addTx(u, "2026-11-20", 90000, "Cafe", food.id);
    await daily(u, "2026-12-01");
    const month = (await recaps(u)).filter((x) => x.period === "month");
    expect(month).toHaveLength(1);
    expect(month[0]).toMatchObject({ period_start: "2026-11-01", period_end: "2026-11-30" });
    expect(month[0].data.totalPaise).toBe(90000);
    const titles = (await notifs(u)).filter((x) => x.kind === "recap").map((x) => x.title).sort();
    expect(titles).toEqual(["Your monthly recap is ready", "Your weekly recap is ready"]);
  });

  it("a missed 1st is caught up later in the month", async () => {
    const u = await newUser();
    const [food] = await cats(u);
    await addTx(u, "2026-11-20", 90000, "Cafe", food.id);
    await daily(u, "2026-12-04");
    expect((await recaps(u)).filter((x) => x.period === "month").map((x) => x.period_start)).toEqual(["2026-11-01"]);
  });

  it("does not write a recap for a period before the user's first transaction", async () => {
    const u = await newUser();
    const [food] = await cats(u);
    await addTx(u, "2026-12-01", 10000, "Cafe", food.id);
    expect(await daily(u, "2026-12-02")).toMatchObject({ recaps: 0 }); // last week and November both ended before it
    expect(await recaps(u)).toHaveLength(0);
  });

  it("running twice on the same day creates no duplicate notifications or recaps", async () => {
    const u = await newUser();
    const [food] = await cats(u);
    await addTx(u, "2026-12-02", 25000, "Cafe", food.id);
    await admin.from("subscriptions").insert({
      user_id: u, merchant_key: "netflix", name: "Netflix", amount_paise: 64900, cycle: "monthly",
      next_renewal: "2026-12-11", last_charged_on: "2026-11-11", status: "confirmed",
    });
    const first = await daily(u, "2026-12-10");
    const before = { n: await notifs(u), r: await recaps(u) };
    const second = await daily(u, "2026-12-10");
    expect(first.notified).toBeGreaterThan(0);
    expect(second).toMatchObject({ notified: 0, recaps: 0 });
    expect(await notifs(u)).toEqual(before.n);
    expect(await recaps(u)).toEqual(before.r);
  });

  it("sends at most one non-exempt notification per day across two runs, and a renewal tomorrow still goes out", async () => {
    const u = await newUser();
    const [a, b] = (await cats(u)).filter((c) => c.kind === "spend");
    await addTx(u, "2026-12-05", 200000, "Shop A", a.id);
    await addTx(u, "2026-12-06", 200000, "Shop B", b.id);
    await admin.from("budgets").insert([
      { user_id: u, category_id: a.id, monthly_paise: 100000 },
      { user_id: u, category_id: b.id, monthly_paise: 100000 },
    ]);
    await daily(u, "2026-12-10");
    await daily(u, "2026-12-10");
    const nonExempt = (await notifs(u)).filter((x) => NON_EXEMPT.includes(x.kind));
    expect(nonExempt).toHaveLength(1);

    await admin.from("subscriptions").insert({
      user_id: u, merchant_key: "hotstar", name: "Hotstar", amount_paise: 29900, cycle: "monthly",
      next_renewal: "2026-12-11", last_charged_on: "2026-11-11", status: "confirmed",
    });
    const third = await daily(u, "2026-12-10");
    expect(third.notified).toBe(1);
    const all = await notifs(u);
    expect(all.filter((x) => NON_EXEMPT.includes(x.kind))).toHaveLength(1);
    expect(all.filter((x) => x.kind === "renewal")).toHaveLength(1);
  });

  it("does not resend a suggestion the user already dismissed, and takes the next one on the next day", async () => {
    const u = await newUser();
    const [a, b] = (await cats(u)).filter((c) => c.kind === "spend");
    await addTx(u, "2026-12-05", 200000, "Shop A", a.id);
    await addTx(u, "2026-12-06", 200000, "Shop B", b.id);
    await admin.from("budgets").insert([
      { user_id: u, category_id: a.id, monthly_paise: 100000 },
      { user_id: u, category_id: b.id, monthly_paise: 100000 },
    ]);
    await daily(u, "2026-12-10");
    const first = (await notifs(u)).filter((x) => NON_EXEMPT.includes(x.kind));
    await admin.from("notifications").update({ dismissed_at: new Date().toISOString() }).eq("id", first[0].id);
    await daily(u, "2026-12-11");
    const after = (await notifs(u)).filter((x) => NON_EXEMPT.includes(x.kind));
    expect(after).toHaveLength(2);
    expect(new Set(after.map((x) => x.dedupe_key)).size).toBe(2);
    await daily(u, "2026-12-12");
    await daily(u, "2026-12-13");
    expect((await notifs(u)).filter((x) => NON_EXEMPT.includes(x.kind)).length).toBeLessThanOrEqual(3);
    expect(new Set((await notifs(u)).map((x) => x.dedupe_key)).size).toBe((await notifs(u)).length);
  });

  describe("price rises", () => {
    async function priceSub(u: string, over: Record<string, unknown>) {
      const { error } = await admin.from("subscriptions").insert({
        user_id: u, merchant_key: "svc", name: "Svc", amount_paise: 79900, previous_amount_paise: 64900, cycle: "monthly",
        last_charged_on: "2026-12-01", next_renewal: "2027-01-01", status: "detected", ...over,
      });
      if (error) throw error;
    }
    async function setup() {
      const u = await newUser();
      const [food] = await cats(u);
      await addTx(u, "2026-12-02", 100, "Tea", food.id);
      return u;
    }

    it("notifies a fresh rise with the new amount in the dedupe key", async () => {
      const u = await setup();
      await priceSub(u, {});
      await daily(u, "2026-12-10");
      const p = (await notifs(u)).filter((x) => x.kind === "price_rise");
      expect(p).toHaveLength(1);
      expect(p[0].dedupe_key).toContain("79900");
    });

    it("stays quiet about a stale rise (last charge more than 35 days ago)", async () => {
      const u = await setup();
      await priceSub(u, { last_charged_on: "2026-10-20", next_renewal: "2026-12-20" });
      await daily(u, "2026-12-10");
      expect((await notifs(u)).filter((x) => x.kind === "price_rise")).toHaveLength(0);
    });

    it("stays quiet about a dismissed sub", async () => {
      const u = await setup();
      await priceSub(u, { status: "dismissed" });
      await daily(u, "2026-12-10");
      expect((await notifs(u)).filter((x) => x.kind === "price_rise")).toHaveLength(0);
    });

    it("stays quiet when the amount was set by the user and detection has not released it", async () => {
      const u = await setup();
      await priceSub(u, { amount_set_by_user: true, status: "confirmed" });
      await daily(u, "2026-12-10");
      expect((await notifs(u)).filter((x) => x.kind === "price_rise")).toHaveLength(0);
    });
  });

  it("tells a user whose Gmail access expired, once", async () => {
    const u = await newUser();
    const [food] = await cats(u);
    await addTx(u, "2026-12-02", 100, "Tea", food.id);
    const { data: conn, error } = await admin.from("gmail_connections")
      .insert({ user_id: u, refresh_token_enc: "v1:x:y:z", status: "expired", email: "a@b.c" }).select("connected_at").single();
    if (error) throw error;
    await daily(u, "2026-12-10");
    await daily(u, "2026-12-11");
    const g = (await notifs(u)).filter((x) => x.kind === "gmail");
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ title: "Gmail disconnected", href: "/settings", dedupe_key: `gmail:expired:${conn!.connected_at}` });
  });

  it("detects subscriptions from transactions and counts them", async () => {
    const u = await newUser();
    const [food] = await cats(u);
    for (const d of ["2026-09-05", "2026-10-05", "2026-11-05"]) await addTx(u, d, 64900, "Netflix", food.id);
    const r = await daily(u, "2026-12-01");
    expect(r.subs).toBe(1);
    const { data } = await admin.from("subscriptions").select("merchant_key, status").eq("user_id", u);
    expect(data).toEqual([{ merchant_key: "netflix", status: "detected" }]);
  });
});

describe("weekly recap timing", () => {
  it("lastCompleteWeekStart: Sunday from 20:00 IST counts the current week, earlier uses the previous one", () => {
    expect(lastCompleteWeekStart("2026-12-13", 21)).toBe("2026-12-07");
    expect(lastCompleteWeekStart("2026-12-13", 20)).toBe("2026-12-07");
    expect(lastCompleteWeekStart("2026-12-13", 19)).toBe("2026-11-30");
    expect(lastCompleteWeekStart("2026-12-13", 12)).toBe("2026-11-30");
    expect(lastCompleteWeekStart("2026-12-14", 0)).toBe("2026-12-07");
    expect(lastCompleteWeekStart("2026-12-09", 12)).toBe("2026-11-30");
  });

  it("Sunday noon IST still gives the previous week; Monday catches up 7-13 Dec", async () => {
    const u = await newUser();
    const [food] = await cats(u);
    await addTx(u, "2026-12-02", 25000, "Cafe", food.id);
    await addTx(u, "2026-12-09", 25000, "Cafe", food.id);
    await daily(u, "2026-12-13", 12);
    expect((await recaps(u)).map((x) => x.period_start)).toEqual(["2026-11-30"]);
    await daily(u, "2026-12-14", 9);
    expect((await recaps(u)).map((x) => x.period_start)).toEqual(["2026-11-30", "2026-12-07"]);
  });
});

describe("robustness", () => {
  it("recovers a recap-ready notice that was lost after the recap was written", async () => {
    const u = await newUser();
    const [food] = await cats(u);
    await addTx(u, "2026-12-02", 25000, "Cafe", food.id);
    await admin.from("recaps").insert({ user_id: u, period: "week", period_start: "2026-11-30", period_end: "2026-12-06", data: { totalPaise: 1 }, wording: "w" });
    const r = await daily(u, "2026-12-09");
    expect(r).toMatchObject({ recaps: 0, notified: 1 });
    const { data: rec } = await admin.from("recaps").select("id").eq("user_id", u).single();
    const n = (await notifs(u)).filter((x) => x.kind === "recap");
    expect(n).toHaveLength(1);
    expect(n[0].href).toBe(`/history/${rec!.id}`);
    expect(await daily(u, "2026-12-09")).toMatchObject({ notified: 0 });
  });

  it("two runs at once for the same user create no duplicate notifications or recaps", async () => {
    const u = await newUser();
    const [a, b] = (await cats(u)).filter((c) => c.kind === "spend");
    await addTx(u, "2026-12-02", 200000, "Shop A", a.id);
    await addTx(u, "2026-12-03", 200000, "Shop B", b.id);
    await admin.from("budgets").insert([
      { user_id: u, category_id: a.id, monthly_paise: 100000 },
      { user_id: u, category_id: b.id, monthly_paise: 100000 },
    ]);
    await Promise.all([daily(u, "2026-12-10"), daily(u, "2026-12-10"), daily(u, "2026-12-10")]);
    const all = await notifs(u);
    expect(new Set(all.map((x) => x.dedupe_key)).size).toBe(all.length);
    expect(all.filter((x) => NON_EXEMPT.includes(x.kind))).toHaveLength(1);
    expect((await recaps(u)).length).toBe(1);
  });

  it("the database allows one non-exempt notification per user per day, but any number of exempt ones", async () => {
    const u = await newUser();
    const row = (kind: string, key: string, notify_day: string | null) => ({ user_id: u, kind, title: "t", body: "b", dedupe_key: key, notify_day });
    expect((await admin.from("notifications").insert(row("pace", "p1", "2026-12-10"))).error).toBeNull();
    expect((await admin.from("notifications").insert(row("pace", "p2", "2026-12-10"))).error?.code).toBe("23505");
    expect((await admin.from("notifications").insert(row("pace", "p3", "2026-12-11"))).error).toBeNull();
    expect((await admin.from("notifications").insert([row("renewal", "r1", null), row("renewal", "r2", null)])).error).toBeNull();
  });

  it("sets notify_day to the IST date on suggestion notifications only", async () => {
    const u = await newUser();
    const [a] = (await cats(u)).filter((c) => c.kind === "spend");
    await addTx(u, "2026-12-02", 200000, "Shop A", a.id);
    await admin.from("budgets").insert({ user_id: u, category_id: a.id, monthly_paise: 100000 });
    await daily(u, "2026-12-10");
    for (const x of await notifs(u)) expect(x.notify_day).toBe(NON_EXEMPT.includes(x.kind) ? "2026-12-10" : null);
  });

  it("tells a no-transaction user whose Gmail expired, and the user list includes them", async () => {
    const u = await newUser();
    const { error } = await admin.from("gmail_connections").insert({ user_id: u, refresh_token_enc: "v1:x:y:z", status: "expired" });
    expect(error).toBeNull();
    const fresh = await newUser();
    const withTx = await newUser();
    await addTx(withTx, "2026-12-02", 100, "Tea", (await cats(withTx))[0].id);
    expect(await daily(u, "2026-12-10")).toMatchObject({ notified: 1 });
    expect((await notifs(u)).map((x) => x.kind)).toEqual(["gmail"]);
    const ids = await dailyUserIds(admin);
    expect(ids).toContain(u);
    expect(ids).toContain(withTx);
    expect(ids).not.toContain(fresh);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("builds Anthropic clients with explicit timeouts and one retry", () => {
    const seen: unknown[] = [];
    class Fake { constructor(o: unknown) { seen.push(o); } }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    newAnthropic("recap", Fake as any);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    newAnthropic("extract", Fake as any);
    expect(seen).toEqual([{ timeout: 15_000, maxRetries: 1 }, { timeout: 20_000, maxRetries: 1 }]);
    const real = newAnthropic("recap", undefined);
    expect([real.timeout, real.maxRetries]).toEqual([15_000, 1]);
  });
});

describe("notification and recap data functions", () => {
  it("lists, counts, reads, dismisses; keeps users apart", async () => {
    const a = await newUser();
    const b = await newUser();
    const mk = (userId: string, kind: string, key: string, at: string) => ({
      user_id: userId, kind, title: `t-${key}`, body: "b", href: "/x", dedupe_key: key, created_at: at,
    });
    const { error } = await admin.from("notifications").insert([
      mk(a, "budget100", "k1", "2026-12-01T10:00:00Z"),
      mk(a, "recap", "k2", "2026-12-02T10:00:00Z"),
      mk(a, "pace", "k3", "2026-12-03T10:00:00Z"),
      mk(a, "gmail", "k4", "2026-12-04T10:00:00Z"),
      mk(b, "pace", "k5", "2026-12-05T10:00:00Z"),
    ]);
    expect(error).toBeNull();
    const ca = await signedIn(a);

    const all = await listNotifications(ca, { limit: 10 });
    expect(all.map((x) => x.title)).toEqual(["t-k4", "t-k3", "t-k2", "t-k1"]);
    expect((await listNotifications(ca, { limit: 2 })).map((x) => x.title)).toEqual(["t-k4", "t-k3"]);
    expect(await unreadCount(ca)).toBe(4);
    expect((await activeSuggestions(ca, 10)).map((x) => x.title)).toEqual(["t-k3", "t-k1"]);

    await markRead(ca, all[0].id);
    expect(await unreadCount(ca)).toBe(3);
    await dismissNotification(ca, all[1].id); // k3
    expect((await activeSuggestions(ca, 10)).map((x) => x.title)).toEqual(["t-k1"]);
    expect((await listNotifications(ca, { limit: 10 })).map((x) => x.title)).toEqual(["t-k4", "t-k2", "t-k1"]);
    expect(await unreadCount(ca)).toBe(2);
    await markAllRead(ca);
    expect(await unreadCount(ca)).toBe(0);

    // B's rows are untouched by A's actions
    const { data } = await admin.from("notifications").select("read_at, dismissed_at").eq("user_id", b);
    expect(data).toEqual([{ read_at: null, dismissed_at: null }]);
    // and A cannot touch B's row
    const { data: bRows } = await admin.from("notifications").select("id").eq("user_id", b);
    await markRead(ca, bRows![0].id).catch(() => undefined);
    const { data: still } = await admin.from("notifications").select("read_at").eq("id", bRows![0].id).single();
    expect(still!.read_at).toBeNull();
  });

  it("lists and fetches only the caller's recaps", async () => {
    const a = await newUser();
    const b = await newUser();
    const row = (userId: string, start: string) => ({
      user_id: userId, period: "week", period_start: start, period_end: start, data: { totalPaise: 1 }, wording: `w-${start}`,
    });
    await admin.from("recaps").insert([row(a, "2026-11-23"), row(a, "2026-11-30"), row(b, "2026-11-30")]);
    const ca = await signedIn(a);
    const list = await listRecaps(ca);
    expect(list.map((x) => x.periodStart)).toEqual(["2026-11-30", "2026-11-23"]);
    expect(await getRecap(ca, list[0].id)).toMatchObject({ wording: "w-2026-11-30", period: "week" });
    const { data: bRow } = await admin.from("recaps").select("id").eq("user_id", b).single();
    expect(await getRecap(ca, bRow!.id)).toBeNull();
    expect(await getRecap(ca, "not-a-uuid")).toBeNull();
  });

  it("empty states for a brand-new user", async () => {
    const c = await signedIn(await newUser());
    expect(await listNotifications(c, { limit: 5 })).toEqual([]);
    expect(await unreadCount(c)).toBe(0);
    expect(await activeSuggestions(c, 5)).toEqual([]);
    expect(await listRecaps(c)).toEqual([]);
  });
});

describe("/api/cron/daily", () => {
  const prev = process.env.CRON_SECRET;
  beforeEach(() => {
    process.env.CRON_SECRET = "daily-secret";
  });
  afterEach(() => {
    setDailyDepsForTest(null);
    if (prev === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prev;
  });
  const req = (auth?: string, method = "POST") =>
    new Request("http://x/api/cron/daily", { method, headers: auth ? { authorization: auth } : {} });

  function rt(over: Partial<DailyRuntime> = {}): DailyRuntime & { drained: number } {
    const o = {
      drained: 0,
      admin: () => admin,
      userIds: async () => [] as string[],
      writer: () => writer,
      now: () => at("2026-12-13", 21),
      drainSms: async () => {
        o.drained++;
      },
      ...over,
    };
    return o as DailyRuntime & { drained: number };
  }

  it("401 without or with a wrong secret, and runs nothing", async () => {
    const r = rt({ userIds: vi.fn(async () => ["x"]) });
    setDailyDepsForTest(r);
    expect((await POST(req())).status).toBe(401);
    expect((await POST(req("Bearer nope"))).status).toBe(401);
    expect((await GET(req("Bearer nope", "GET"))).status).toBe(401);
    expect(r.userIds).not.toHaveBeenCalled();
  });

  it("runs every user, isolates a failing one, hides the error detail, and drains SMS", async () => {
    const ok1 = await newUser();
    const ok2 = await newUser();
    for (const u of [ok1, ok2]) {
      const [food] = await cats(u);
      await addTx(u, "2026-12-08", 25000, "Cafe", food.id);
    }
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = rt({ userIds: async () => [ok1, "not-a-uuid", ok2] });
    setDailyDepsForTest(r);
    const res = await GET(req("Bearer daily-secret", "GET"));
    spy.mockRestore();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.results).toHaveLength(3);
    expect(body.results[0]).toMatchObject({ userId: ok1, recaps: 1 });
    expect(body.results[1]).toEqual({ userId: "not-a-uuid", error: "daily_failed" });
    expect(body.results[2]).toMatchObject({ userId: ok2, recaps: 1 });
    expect(body.remaining).toBe(0);
    expect(r.drained).toBe(1);
  });

  it("stops starting new users after the time budget and reports how many were left", async () => {
    let t = 0;
    const u = await newUser();
    const [food] = await cats(u);
    await addTx(u, "2026-12-08", 25000, "Cafe", food.id);
    const ids = [u, "second", "third"];
    const r = rt({
      userIds: async () => ids,
      clock: () => {
        const v = t;
        t += 130_000; // each look at the clock costs 130 s
        return v;
      },
    });
    setDailyDepsForTest(r);
    const body = await (await POST(req("Bearer daily-secret"))).json();
    expect(body.results.length).toBeLessThan(3);
    expect(body.results.length + body.remaining).toBe(3);
    expect(body.remaining).toBeGreaterThan(0);
  });
});
