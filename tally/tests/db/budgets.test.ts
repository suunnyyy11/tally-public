import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import { listBudgets, setBudget, setBudgets, suggestedBudgets, suggestionsFromHistory } from "../../src/lib/data/budgets";
import { tx } from "../money/fixtures";
import { listCategories } from "../../src/lib/data/categories";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const userIds: string[] = [];
let sb: SupabaseClient;
let other: SupabaseClient;
let cats: Record<string, string> = {};

async function makeUser(tag: string) {
  const email = `bud-${tag}-${run}@tally.test`;
  const u = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (u.error) throw u.error;
  userIds.push(u.data.user.id);
  const client = createClient(env.url, env.anon, { auth: { persistSession: false } });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return client;
}

beforeAll(async () => {
  sb = await makeUser("a");
  other = await makeUser("b");
  cats = Object.fromEntries((await listCategories(sb)).map((c) => [c.name, c.id]));
});

afterAll(async () => {
  for (const id of userIds) {
    const r = await admin.auth.admin.deleteUser(id);
    expect(r.error).toBeNull();
  }
});

const amountOf = async (client: SupabaseClient, id: string) =>
  (await listBudgets(client)).find((b) => b.categoryId === id)?.monthlyPaise;

describe("setBudget", () => {
  it("creates a budget", async () => {
    await setBudget(sb, cats["Food delivery"], 400000);
    expect(await amountOf(sb, cats["Food delivery"])).toBe(400000);
  });

  it("updates the row instead of duplicating it", async () => {
    await setBudget(sb, cats["Food delivery"], 450000);
    const rows = (await listBudgets(sb)).filter((b) => b.categoryId === cats["Food delivery"]);
    expect(rows).toEqual([{ categoryId: cats["Food delivery"], monthlyPaise: 450000 }]);
  });

  it("removes the budget when set to 0", async () => {
    await setBudget(sb, cats["Food delivery"], 0);
    expect(await amountOf(sb, cats["Food delivery"])).toBeUndefined();
    await expect(setBudget(sb, cats["Food delivery"], 0)).resolves.toBeUndefined();
  });

  it("rejects negative and non-integer amounts", async () => {
    await expect(setBudget(sb, cats["Bills"], -100)).rejects.toThrow();
    await expect(setBudget(sb, cats["Bills"], 100.5)).rejects.toThrow();
  });

  it("rejects a budget on Income, in both setters, saving nothing", async () => {
    await expect(setBudget(sb, cats["Income"], 100000)).rejects.toThrow("Income can't have a budget.");
    await expect(setBudgets(sb, { [cats["Income"]]: 100000, [cats["Shopping"]]: 100000 })).rejects.toThrow(
      "Income can't have a budget.",
    );
    expect(await amountOf(sb, cats["Income"])).toBeUndefined();
    expect(await amountOf(sb, cats["Shopping"])).toBeUndefined();
  });

  it("gives a friendly error for a missing category", async () => {
    await expect(setBudget(sb, "00000000-0000-0000-0000-000000000000", 100000)).rejects.toThrow(
      "That category no longer exists.",
    );
  });

  it("rejects another user's category and saves nothing", async () => {
    const theirs = (await listCategories(other))[0].id;
    await expect(setBudget(sb, theirs, 100000)).rejects.toThrow();
    expect(await listBudgets(other)).toEqual([]);
  });
});

describe("setBudgets", () => {
  it("writes several budgets at once and is idempotent", async () => {
    await setBudgets(sb, { [cats["Groceries"]]: 600000, [cats["Bills"]]: 250000 });
    await setBudgets(sb, { [cats["Groceries"]]: 600000, [cats["Bills"]]: 250000 });
    const map = Object.fromEntries((await listBudgets(sb)).map((b) => [b.categoryId, b.monthlyPaise]));
    expect(map).toEqual({ [cats["Groceries"]]: 600000, [cats["Bills"]]: 250000 });
  });

  it("is a no-op for an empty map", async () => {
    await expect(setBudgets(sb, {})).resolves.toBeUndefined();
  });
});

describe("suggestedBudgets", () => {
  it("rounds usual x 1.05 to the nearest 500 rupees", () => {
    expect(suggestedBudgets({ food: 381000 })).toEqual({ food: 400000 });
  });
  it("is empty for null", () => {
    expect(suggestedBudgets(null)).toEqual({});
  });
  it("floors at 500 rupees and skips zero usual", () => {
    expect(suggestedBudgets({ a: 1000, b: 0 })).toEqual({ a: 50000 });
  });
});

describe("suggestionsFromHistory", () => {
  // Started on 20 Oct (partial), then a full November. Today is 9 Dec.
  const txs = [
    tx({ date: "2026-10-20", amountPaise: 100000, categoryId: "food" }),
    tx({ date: "2026-11-01", amountPaise: 400000, categoryId: "food" }),
    tx({ date: "2026-11-15", amountPaise: 400000, categoryId: "income-cat", kind: "income" }),
  ];
  const spend = new Set(["food"]);

  it("skips a partial first month, so the saved figure matches a full month", () => {
    // November alone: 4,000 x 1.05 = 4,200 -> 4,000. With partial October averaged in: 2,500 x 1.05 -> 2,500.
    expect(suggestionsFromHistory(txs, "2026-12-09", "2026-10-20", spend)).toEqual({ food: 400000 });
  });
  it("keeps the first month when it started by the 3rd", () => {
    expect(suggestionsFromHistory(txs, "2026-12-09", "2026-10-02", spend)).toEqual({ food: 250000 });
  });
  it("only suggests spend categories", () => {
    expect(suggestionsFromHistory(txs, "2026-12-09", null, new Set())).toEqual({});
  });
});
