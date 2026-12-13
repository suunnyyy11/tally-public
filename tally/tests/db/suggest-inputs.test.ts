import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import { emptySuggestionInputs, loadSuggestionInputs } from "../../src/lib/suggest/inputs";
import { buildSuggestions } from "../../src/lib/suggest/rules";
import { addDays, todayIST } from "../../src/lib/money/dates";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const email = `inp-${run}@tally.test`;
let userId = "";
let rls: SupabaseClient;
const today = todayIST();

beforeAll(async () => {
  const u = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (u.error) throw u.error;
  userId = u.data.user.id;
  rls = createClient(env.url, env.anon, { auth: { persistSession: false } });
  const { error } = await rls.auth.signInWithPassword({ email, password });
  if (error) throw error;
  const base = { amount_set_by_user: false, user_id: userId, cycle: "monthly", status: "confirmed", next_renewal: addDays(today, 20) };
  const ins = await admin.from("subscriptions").insert([
    // user typed this amount: its rise is not news
    { ...base, merchant_key: "typed", name: "Typed", amount_paise: 79900, previous_amount_paise: 64900, last_charged_on: addDays(today, -3), amount_set_by_user: true },
    // a real, fresh price rise
    { ...base, merchant_key: "fresh", name: "Fresh", amount_paise: 29900, previous_amount_paise: 19900, last_charged_on: addDays(today, -3) },
    // price rise charged too long ago to be news
    { ...base, merchant_key: "stale", name: "Stale", amount_paise: 29900, previous_amount_paise: 19900, last_charged_on: addDays(today, -60) },
    { ...base, merchant_key: "gone", name: "Gone", amount_paise: 29900, previous_amount_paise: 19900, last_charged_on: addDays(today, -3), status: "dismissed" },
  ]);
  if (ins.error) throw ins.error;
  const cats = await admin.from("categories").select("id").eq("user_id", userId).limit(1);
  const rows = Array.from({ length: 30 }, (_, i) => ({
    user_id: userId, occurred_on: addDays(today, -i * 10), amount_paise: 10000 + i, counted_paise: 10000 + i,
    kind: "spend", merchant: "Shop", merchant_key: "shop", category_id: cats.data![0].id, source: "quick",
  }));
  const t = await admin.from("transactions").insert(rows);
  if (t.error) throw t.error;
});

afterAll(async () => {
  await admin.auth.admin.deleteUser(userId);
});

describe("loadSuggestionInputs", () => {
  it("normalises subscriptions: drops dismissed, 35-day freshness, no price rise for typed amounts", async () => {
    const inp = await loadSuggestionInputs(rls, userId, today);
    expect(inp.subs.map((s) => s.merchantKey).sort()).toEqual(["fresh", "stale", "typed"]);
    const by = Object.fromEntries(inp.subs.map((s) => [s.merchantKey, s.previousAmountPaise]));
    expect(by).toEqual({ typed: null, fresh: 19900, stale: null });
    const kinds = buildSuggestions(inp).filter((s) => s.kind === "price_rise").map((s) => s.title);
    expect(kinds).toHaveLength(1);
    expect(kinds[0]).toContain("Fresh");
  });

  it("gives the same suggestions with the RLS client and the admin client", async () => {
    const a = await loadSuggestionInputs(rls, userId, today);
    const b = await loadSuggestionInputs(admin, userId, today);
    expect(buildSuggestions(a)).toEqual(buildSuggestions(b));
    expect(a.txs.length).toBe(30);
    expect(b.txs.length).toBe(30);
    expect(a.firstDate).toBe(b.firstDate);
  });

  it("reads the 400-day window, not 3 months", async () => {
    const inp = await loadSuggestionInputs(rls, userId, today);
    expect(inp.txs.some((t) => t.date < addDays(today, -200))).toBe(true);
  });

  it("with the admin client and two users present, returns only the requested user's rows", async () => {
    const other = await admin.auth.admin.createUser({ email: `inp-o-${run}@tally.test`, password, email_confirm: true });
    if (other.error) throw other.error;
    const oid = other.data.user.id;
    try {
      const cat = await admin.from("categories").select("id").eq("user_id", oid).limit(1);
      await admin.from("transactions").insert({
        user_id: oid, occurred_on: today, amount_paise: 5000, counted_paise: 5000, kind: "spend", merchant: "Other", merchant_key: "other",
        category_id: cat.data![0].id, source: "quick",
      });
      await admin.from("subscriptions").insert({
        user_id: oid, merchant_key: "othersub", name: "OtherSub", amount_paise: 100, cycle: "monthly", status: "confirmed", amount_set_by_user: false,
      });
      const mine = await loadSuggestionInputs(admin, userId, today);
      expect(mine.txs).toHaveLength(30);
      expect(mine.txs.some((t) => t.merchant === "Other")).toBe(false);
      expect(mine.subs.some((s) => s.merchantKey === "othersub")).toBe(false);
      const theirs = await loadSuggestionInputs(admin, oid, today);
      expect(theirs.txs).toHaveLength(1);
      expect(theirs.subs.map((s) => s.merchantKey)).toEqual(["othersub"]);
    } finally {
      await admin.auth.admin.deleteUser(oid);
    }
  });

  it("empty inputs produce no suggestions", () => {
    const e = emptySuggestionInputs(today);
    expect(e).toMatchObject({ txs: [], subs: [], budgets: [], categories: [], firstDate: null });
    expect(buildSuggestions(e)).toEqual([]);
  });
});
