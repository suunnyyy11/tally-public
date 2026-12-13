import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const emails = { a: `a-${run}@tally.test`, b: `b-${run}@tally.test` };
let idA = "";
let idB = "";
let clientA: SupabaseClient;
let clientB: SupabaseClient;

async function signIn(email: string) {
  const c = createClient(env.url, env.anon, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return c;
}

beforeAll(async () => {
  const a = await admin.auth.admin.createUser({ email: emails.a, password, email_confirm: true });
  const b = await admin.auth.admin.createUser({ email: emails.b, password, email_confirm: true });
  if (a.error || b.error) throw a.error ?? b.error;
  idA = a.data.user.id;
  idB = b.data.user.id;
  clientA = await signIn(emails.a);
  clientB = await signIn(emails.b);
});

afterAll(async () => {
  const a = await admin.auth.admin.deleteUser(idA);
  const b = await admin.auth.admin.deleteUser(idB);
  expect(a.error).toBeNull();
  expect(b.error).toBeNull();
});

describe("default categories", () => {
  it("seeds 11 categories per user, with Other and Income as system", async () => {
    const { data, error } = await clientA.from("categories").select("*").order("sort").order("name");
    expect(error).toBeNull();
    expect(data).toHaveLength(11);
    expect(data!.map((c) => c.name)).toEqual([
      "Food delivery", "Groceries", "Transport", "Travel", "Shopping", "Going out",
      "Bills", "Subscriptions", "People", "Other", "Income",
    ]);
    const system = data!.filter((c) => c.is_system).map((c) => c.name).sort();
    expect(system).toEqual(["Income", "Other"]);
    expect(data!.find((c) => c.name === "Income")!.kind).toBe("income");
  });
});

let txA = "";

async function catId(c: SupabaseClient) {
  const { data } = await c.from("categories").select("id").eq("name", "Other");
  return data![0].id as string;
}

describe("row level security", () => {
  it("B cannot see A's transactions", async () => {
    const ins = await clientA.from("transactions").insert({
      user_id: idA, occurred_on: "2026-01-05", amount_paise: 12300, kind: "spend",
      category_id: await catId(clientA), source: "quick",
    }).select().single();
    expect(ins.error).toBeNull();
    txA = ins.data!.id;

    const { data: mine } = await clientA.from("transactions").select("id");
    expect(mine).toHaveLength(1);
    const { data: theirs, error } = await clientB.from("transactions").select("id");
    expect(error).toBeNull();
    expect(theirs).toHaveLength(0);
  });

  it("B cannot insert a row owned by A (RLS 42501)", async () => {
    const { error } = await clientB.from("transactions").insert({
      user_id: idA, occurred_on: "2026-01-05", amount_paise: 100, kind: "spend",
      category_id: await catId(clientB), source: "quick",
    });
    expect(error?.code).toBe("42501");
  });

  it("B cannot update or delete A's transaction", async () => {
    const upd = await clientB.from("transactions").update({ amount_paise: 1 }).eq("id", txA).select();
    expect(upd.error).toBeNull();
    expect(upd.data).toHaveLength(0);
    const del = await clientB.from("transactions").delete().eq("id", txA).select();
    expect(del.error).toBeNull();
    expect(del.data).toHaveLength(0);
    const { data } = await admin.from("transactions").select("amount_paise").eq("id", txA);
    expect(data).toEqual([{ amount_paise: 12300 }]);
  });

  it("B cannot reassign their own row to A", async () => {
    const ins = await clientB.from("transactions").insert({
      user_id: idB, occurred_on: "2026-01-06", amount_paise: 500, kind: "spend",
      category_id: await catId(clientB), source: "quick",
    }).select().single();
    expect(ins.error).toBeNull();
    const upd = await clientB.from("transactions").update({ user_id: idA }).eq("id", ins.data!.id);
    expect(upd.error?.code).toBe("42501");
  });

  it("B cannot use A's category on a transaction, budget or rule", async () => {
    const other = await catId(clientA);
    const tx = await clientB.from("transactions").insert({
      user_id: idB, occurred_on: "2026-01-05", amount_paise: 100, kind: "spend",
      category_id: other, source: "quick",
    });
    expect(tx.error?.code).toBe("23503");
    const bud = await clientB.from("budgets").insert({ user_id: idB, category_id: other, monthly_paise: 100 });
    expect(bud.error?.code).toBe("23503");
    const rule = await clientB.from("merchant_rules").insert({ user_id: idB, merchant_key: "x", category_id: other });
    expect(rule.error?.code).toBe("23503");
  });

  it("isolates budgets and merchant_rules", async () => {
    const cat = await catId(clientA);
    expect((await clientA.from("budgets").insert({ user_id: idA, category_id: cat, monthly_paise: 5000 })).error).toBeNull();
    expect((await clientA.from("merchant_rules").insert({ user_id: idA, merchant_key: "swiggy", category_id: cat })).error).toBeNull();
    expect((await clientB.from("budgets").select("*")).data).toHaveLength(0);
    expect((await clientB.from("merchant_rules").select("*")).data).toHaveLength(0);
    const bud = await clientB.from("budgets").insert({ user_id: idA, category_id: cat, monthly_paise: 1 });
    expect(bud.error?.code).toBe("42501");
    const rule = await clientB.from("merchant_rules").insert({ user_id: idA, merchant_key: "y", category_id: cat });
    expect(rule.error?.code).toBe("42501");
  });
});
