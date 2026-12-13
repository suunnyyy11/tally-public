import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import { parseSearch, searchTransactions } from "../../src/lib/data/search";
import { getRecap, listRecaps } from "../../src/lib/data/recaps";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const emails = { a: `srch-a-${run}@tally.test`, b: `srch-b-${run}@tally.test` };
let idA = "";
let idB = "";
let a: SupabaseClient;
let b: SupabaseClient;
let catsA: Record<string, string> = {};

async function signIn(email: string) {
  const c = createClient(env.url, env.anon, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return c;
}

async function tx(userId: string, cats: Record<string, string>, over: Record<string, unknown>) {
  const { error } = await admin.from("transactions").insert({
    user_id: userId, occurred_on: "2026-12-05", amount_paise: 50000, counted_paise: 50000, kind: "spend",
    merchant: "Swiggy", merchant_key: "swiggy", category_id: cats["Other"], source: "email", ...over,
  });
  if (error) throw error;
}

beforeAll(async () => {
  const ua = await admin.auth.admin.createUser({ email: emails.a, password, email_confirm: true });
  const ub = await admin.auth.admin.createUser({ email: emails.b, password, email_confirm: true });
  if (ua.error || ub.error) throw ua.error ?? ub.error;
  idA = ua.data.user.id;
  idB = ub.data.user.id;
  a = await signIn(emails.a);
  b = await signIn(emails.b);
  const ca = await admin.from("categories").select("id, name").eq("user_id", idA);
  const cb = await admin.from("categories").select("id, name").eq("user_id", idB);
  catsA = Object.fromEntries((ca.data ?? []).map((c) => [c.name, c.id]));
  const catsB = Object.fromEntries((cb.data ?? []).map((c) => [c.name, c.id]));
  await tx(idA, catsA, { merchant: "Swiggy", amount_paise: 64900, occurred_on: "2026-12-05", category_id: catsA["Food delivery"] });
  await tx(idA, catsA, { merchant: "Swiggy Instamart", amount_paise: 30000, occurred_on: "2026-12-07", category_id: catsA["Groceries"] });
  await tx(idA, catsA, { merchant: "50% off store", amount_paise: 12300, occurred_on: "2026-12-09" });
  await tx(idA, catsA, { merchant: "500 Rupee Cafe", amount_paise: 12400, occurred_on: "2026-12-10" });
  await tx(idA, catsA, { merchant: "Snake_case Shop", amount_paise: 12500, occurred_on: "2026-12-11" });
  await tx(idA, catsA, { merchant: "SnakeXcase Shop", amount_paise: 12600, occurred_on: "2026-12-11" });
  await tx(idA, catsA, { merchant: "Big, Bazaar (west)", amount_paise: 77700, occurred_on: "2026-12-12" });
  await tx(idB, catsB, { merchant: "Swiggy", amount_paise: 64900, occurred_on: "2026-12-05" });
  await tx(idB, catsB, { merchant: "50% off store", amount_paise: 12300, occurred_on: "2026-12-09" });
});

afterAll(async () => {
  await admin.auth.admin.deleteUser(idA);
  await admin.auth.admin.deleteUser(idB);
});

const names = (rows: { merchant: string }[]) => rows.map((r) => r.merchant);

describe("searchTransactions", () => {
  it("matches merchant text case-insensitively, newest first, with via set", async () => {
    const rows = await searchTransactions(a, parseSearch({ q: "SWI" }));
    expect(names(rows)).toEqual(["Swiggy Instamart", "Swiggy"]);
    expect(rows[0].via).toBe("email");
  });

  it("matches a literal % only, not as a wildcard", async () => {
    expect(names(await searchTransactions(a, parseSearch({ q: "50%" })))).toEqual(["50% off store"]);
    expect(names(await searchTransactions(a, parseSearch({ q: "%" })))).toEqual(["50% off store"]);
  });

  it("matches a literal _ only, not as a one-character wildcard", async () => {
    expect(names(await searchTransactions(a, parseSearch({ q: "snake_case" })))).toEqual(["Snake_case Shop"]);
  });

  it("is safe with commas, parentheses, quotes and PostgREST syntax in the text", async () => {
    expect(names(await searchTransactions(a, parseSearch({ q: "Big, Bazaar (west)" })))).toEqual(["Big, Bazaar (west)"]);
    for (const q of ["a,b)", "x'; drop table transactions;--", "),id.neq.0,(", "\\", "*"]) {
      const rows = await searchTransactions(a, parseSearch({ q }));
      expect(Array.isArray(rows)).toBe(true);
    }
    expect(await searchTransactions(a, parseSearch({ q: "),id.neq.0,(" }))).toEqual([]);
  });

  it("filters by exact amount, ranges and comparisons", async () => {
    expect(names(await searchTransactions(a, parseSearch({ q: "649" })))).toEqual(["Swiggy"]);
    expect(names(await searchTransactions(a, parseSearch({ q: "₹649" })))).toEqual(["Swiggy"]);
    expect(names(await searchTransactions(a, parseSearch({ q: "300-650" })))).toEqual(["Swiggy Instamart", "Swiggy"]);
    expect(names(await searchTransactions(a, parseSearch({ q: ">700" })))).toEqual(["Big, Bazaar (west)"]);
    expect((await searchTransactions(a, parseSearch({ q: "<125" }))).length).toBe(2);
  });

  it("filters by category", async () => {
    const rows = await searchTransactions(a, parseSearch({ category: catsA["Groceries"] }));
    expect(names(rows)).toEqual(["Swiggy Instamart"]);
  });

  it("date range is inclusive at both ends", async () => {
    const rows = await searchTransactions(a, parseSearch({ from: "2026-12-05", to: "2026-12-07" }));
    expect(names(rows)).toEqual(["Swiggy Instamart", "Swiggy"]);
    expect(names(await searchTransactions(a, parseSearch({ from: "2026-12-12" })))).toEqual(["Big, Bazaar (west)"]);
  });

  it("combines filters", async () => {
    const f = parseSearch({ q: "swiggy", category: catsA["Food delivery"], from: "2026-12-01", to: "2026-12-31" });
    expect(names(await searchTransactions(a, f))).toEqual(["Swiggy"]);
  });

  it("caps the result count", async () => {
    expect(await searchTransactions(a, {}, 3)).toHaveLength(3);
    expect((await searchTransactions(a, {}, 100000)).length).toBeLessThanOrEqual(200);
  });

  it("never returns another user's rows", async () => {
    const ra = await searchTransactions(a, parseSearch({ q: "50%" }));
    const rb = await searchTransactions(b, parseSearch({ q: "50%" }));
    expect(ra).toHaveLength(1);
    expect(rb).toHaveLength(1);
    expect(ra[0].id).not.toBe(rb[0].id);
    expect(await searchTransactions(b, parseSearch({ q: "instamart" }))).toEqual([]);
    expect(await searchTransactions(b, parseSearch({ category: catsA["Groceries"] }))).toEqual([]);
  });

  it("returns nothing for a user with no rows", async () => {
    const u = await admin.auth.admin.createUser({ email: `srch-c-${run}@tally.test`, password, email_confirm: true });
    try {
      const c = await signIn(`srch-c-${run}@tally.test`);
      expect(await searchTransactions(c, parseSearch({ q: "swiggy" }))).toEqual([]);
      expect(await listRecaps(c)).toEqual([]);
    } finally {
      await admin.auth.admin.deleteUser(u.data.user!.id);
    }
  });
});

describe("recap access from History", () => {
  it("opens own recap, gives null for another user's recap and for a non-UUID", async () => {
    const data = { period: "week", start: "2026-12-07", end: "2026-12-13", totalPaise: 1, usualPaise: null, top: [], standout: { kind: "quiet", text: "x" }, renewed: [], txCount: 0 };
    const ins = await admin.from("recaps").insert({ user_id: idA, period: "week", period_start: "2026-12-07", period_end: "2026-12-13", data, wording: "ok" }).select("id").single();
    const id = ins.data!.id as string;
    expect((await getRecap(a, id))?.id).toBe(id);
    expect(await getRecap(b, id)).toBeNull();
    expect(await getRecap(a, "not-a-uuid")).toBeNull();
    expect(await getRecap(a, "1 or 1=1")).toBeNull();
  });
});
