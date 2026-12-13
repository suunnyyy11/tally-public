import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import { categoryForMerchant, createCategory, deleteCategory, renameCategory } from "../../src/lib/data/categories";
import { listCategories } from "../../src/lib/data/categories";
import { setTransactionCategory } from "../../src/lib/data/transactions";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const userIds: string[] = [];
let sb: SupabaseClient;
let other: SupabaseClient;
let cats: Record<string, string> = {};
let userId = "";

async function makeUser(tag: string) {
  const email = `cat-${tag}-${run}@tally.test`;
  const u = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (u.error) throw u.error;
  userIds.push(u.data.user.id);
  const client = createClient(env.url, env.anon, { auth: { persistSession: false } });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return { client, id: u.data.user.id };
}

async function insertTx(client: SupabaseClient, merchant: string, categoryId: string, extra: object = {}) {
  const { data, error } = await client
    .from("transactions")
    .insert({
      user_id: userId,
      occurred_on: "2026-12-01",
      amount_paise: 10000,
      counted_paise: 10000,
      kind: "spend",
      merchant,
      merchant_key: merchant.toLowerCase().split("*")[0],
      category_id: categoryId,
      source: "email",
      ...extra,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

beforeAll(async () => {
  const a = await makeUser("a");
  sb = a.client;
  userId = a.id;
  other = (await makeUser("b")).client;
  cats = Object.fromEntries((await listCategories(sb)).map((c) => [c.name, c.id]));
});

afterAll(async () => {
  for (const id of userIds) {
    const r = await admin.auth.admin.deleteUser(id);
    expect(r.error).toBeNull();
  }
});

describe("setTransactionCategory", () => {
  it("teaches the merchant rule, clears needs_check, and applies to similar merchant names", async () => {
    const id = await insertTx(sb, "SWIGGY*BLR", cats["Food delivery"], { needs_check: true });
    await setTransactionCategory(sb, id, cats["Groceries"]);
    const { data } = await sb.from("transactions").select("category_id, needs_check").eq("id", id).single();
    expect(data).toEqual({ category_id: cats["Groceries"], needs_check: false });
    expect(await categoryForMerchant(sb, "Swiggy*Mumbai")).toBe(cats["Groceries"]);
    expect(await categoryForMerchant(sb, "Unknown Shop")).toBeNull();
  });

  it("re-teaching overwrites the rule", async () => {
    const id = await insertTx(sb, "ZOMATO", cats["Food delivery"]);
    await setTransactionCategory(sb, id, cats["Going out"]);
    await setTransactionCategory(sb, id, cats["Shopping"]);
    expect(await categoryForMerchant(sb, "zomato")).toBe(cats["Shopping"]);
  });

  it("rejects another user's category", async () => {
    const otherCats = await listCategories(other);
    const id = await insertTx(sb, "FOREIGN", cats["Bills"]);
    await expect(setTransactionCategory(sb, id, otherCats[0].id)).rejects.toThrow();
    const { data } = await sb.from("transactions").select("category_id").eq("id", id).single();
    expect(data!.category_id).toBe(cats["Bills"]);
  });

  it("rejects a category of the other kind (spend into Income) and changes nothing", async () => {
    const id = await insertTx(sb, "KINDCHECK", cats["Bills"]);
    await expect(setTransactionCategory(sb, id, cats["Income"])).rejects.toThrow();
    const { data } = await sb.from("transactions").select("category_id").eq("id", id).single();
    expect(data!.category_id).toBe(cats["Bills"]);
    expect(await categoryForMerchant(sb, "kindcheck")).toBeNull();
  });

  it("throws for a transaction that is not yours", async () => {
    const id = await insertTx(sb, "MINE", cats["Bills"]);
    await expect(setTransactionCategory(other, id, (await listCategories(other))[0].id)).rejects.toThrow();
  });
});

describe("createCategory / renameCategory", () => {
  it("creates a spend category after the last one", async () => {
    const before = await listCategories(sb);
    const c = await createCategory(sb, "  Pets  ");
    expect(c.name).toBe("Pets");
    expect(c.kind).toBe("spend");
    expect(c.isSystem).toBe(false);
    expect(c.sort).toBe(Math.max(...before.map((x) => x.sort)) + 1);
    cats["Pets"] = c.id;
  });

  it("rejects a duplicate name with a readable error (case-insensitive)", async () => {
    await expect(createCategory(sb, "pets")).rejects.toThrow("You already have a category called pets");
    await expect(renameCategory(sb, cats["Bills"], "GROCERIES")).rejects.toThrow(
      "You already have a category called GROCERIES",
    );
  });

  it("rejects an empty name", async () => {
    await expect(createCategory(sb, "   ")).rejects.toThrow("Give the category a name");
    await expect(renameCategory(sb, cats["Pets"], "")).rejects.toThrow("Give the category a name");
  });

  it("renames", async () => {
    await renameCategory(sb, cats["Pets"], " Pet care ");
    const list = await listCategories(sb);
    expect(list.find((c) => c.id === cats["Pets"])!.name).toBe("Pet care");
  });
});

describe("system categories are protected by the database", () => {
  it("cannot delete Other directly", async () => {
    const { error } = await sb.from("categories").delete().eq("id", cats["Other"]);
    expect(error).not.toBeNull();
    expect((await listCategories(sb)).some((c) => c.id === cats["Other"])).toBe(true);
  });

  it("cannot rename Income, change its kind, or unset is_system", async () => {
    for (const patch of [{ name: "Salary" }, { kind: "spend" }, { is_system: false }]) {
      const { error } = await sb.from("categories").update(patch).eq("id", cats["Income"]);
      expect(error).not.toBeNull();
    }
    expect((await listCategories(sb)).find((c) => c.id === cats["Income"])!.name).toBe("Income");
  });

  it("cannot insert a system category", async () => {
    const { error } = await sb
      .from("categories")
      .insert({ user_id: userId, name: "Sneaky", kind: "spend", is_system: true });
    expect(error).not.toBeNull();
  });

  it("renameCategory refuses a system category", async () => {
    await expect(renameCategory(sb, cats["Income"], "Salary")).rejects.toThrow();
  });
});

describe("deleteCategory", () => {
  it("moves transactions and rules to Other", async () => {
    const pets = (await createCategory(sb, "Pets 2")).id;
    const t1 = await insertTx(sb, "PETSHOP", pets);
    const t2 = await insertTx(sb, "VETCLINIC", pets);
    await setTransactionCategory(sb, t1, pets);
    await deleteCategory(sb, pets);
    const { data } = await sb.from("transactions").select("category_id").in("id", [t1, t2]);
    expect(data!.map((r) => r.category_id)).toEqual([cats["Other"], cats["Other"]]);
    expect(await categoryForMerchant(sb, "petshop")).toBe(cats["Other"]);
    expect((await listCategories(sb)).some((c) => c.id === pets)).toBe(false);
  });

  it("re-points the budget to Other when Other has none", async () => {
    const c = (await createCategory(sb, "Gifts")).id;
    await sb.from("budgets").insert({ user_id: userId, category_id: c, monthly_paise: 300000 });
    await deleteCategory(sb, c);
    const { data } = await sb.from("budgets").select("category_id, monthly_paise");
    expect(data).toEqual([{ category_id: cats["Other"], monthly_paise: 300000 }]);
    await sb.from("budgets").delete().eq("category_id", cats["Other"]);
  });

  it("adds the budget to Other's existing budget (merge)", async () => {
    const c = (await createCategory(sb, "Hobbies")).id;
    await sb.from("budgets").insert([
      { user_id: userId, category_id: cats["Other"], monthly_paise: 100000 },
      { user_id: userId, category_id: c, monthly_paise: 250000 },
    ]);
    await deleteCategory(sb, c);
    const { data } = await sb.from("budgets").select("category_id, monthly_paise");
    expect(data).toEqual([{ category_id: cats["Other"], monthly_paise: 350000 }]);
  });

  it("refuses Other and Income, and a missing id", async () => {
    await expect(deleteCategory(sb, cats["Other"])).rejects.toThrow();
    await expect(deleteCategory(sb, cats["Income"])).rejects.toThrow();
    await expect(deleteCategory(sb, "00000000-0000-0000-0000-000000000000")).rejects.toThrow();
  });

  it("cannot delete another user's category", async () => {
    const theirs = (await createCategory(other, "Theirs")).id;
    await expect(deleteCategory(sb, theirs)).rejects.toThrow();
    expect((await listCategories(other)).some((c) => c.id === theirs)).toBe(true);
  });
});
