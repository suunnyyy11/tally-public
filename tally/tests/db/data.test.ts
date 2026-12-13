import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import {
  addQuickTransaction,
  deleteTransaction,
  lastUsedCategoryIds,
  listTransactions,
  getTransactionEmails,
  getRefundRows,
  markTransfer,
  confirmTransaction,
  editTransaction,
} from "../../src/lib/data/transactions";
import { listCategories } from "../../src/lib/data/categories";
import { listBudgets } from "../../src/lib/data/budgets";
import { spentInMonth } from "../../src/lib/money/totals";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const email = `data-${run}@tally.test`;
let userId = "";
let sb: SupabaseClient;
let cats: Record<string, string> = {};

beforeAll(async () => {
  const u = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (u.error) throw u.error;
  userId = u.data.user.id;
  sb = createClient(env.url, env.anon, { auth: { persistSession: false } });
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  const list = await listCategories(sb);
  cats = Object.fromEntries(list.map((c) => [c.name, c.id]));
});

afterAll(async () => {
  const r = await admin.auth.admin.deleteUser(userId);
  expect(r.error).toBeNull();
});

async function count() {
  const { count } = await sb.from("transactions").select("*", { count: "exact", head: true });
  return count ?? 0;
}

describe("quick add", () => {
  it("parses a messy amount and stores integer paise", async () => {
    const r = await addQuickTransaction(sb, { amount: "₹ 1299.5", categoryId: cats["Groceries"] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { data } = await sb.from("transactions").select("*").eq("id", r.id).single();
    expect(data!.amount_paise).toBe(129950);
    expect(data!.counted_paise).toBe(129950);
    expect(data!.kind).toBe("spend");
    expect(data!.source).toBe("quick");
    expect(data!.merchant).toBe("Groceries");
    expect(data!.merchant_key).toBe("groceries");
  });

  it.each(["-50", "abc", "0", "10000001", ""])("rejects %j and adds nothing", async (amount) => {
    const before = await count();
    const r = await addQuickTransaction(sb, { amount, categoryId: cats["Groceries"] });
    expect(r.ok).toBe(false);
    expect(await count()).toBe(before);
  });

  it("uses the IST calendar date at late night", async () => {
    const r = await addQuickTransaction(sb, {
      amount: "100",
      categoryId: cats["Transport"],
      now: new Date("2026-12-09T18:15:00Z"), // 23:45 IST on 9 Dec
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { data } = await sb.from("transactions").select("occurred_on").eq("id", r.id).single();
    expect(data!.occurred_on).toBe("2026-12-09");
  });

  it("uses the note as merchant, and income kind for the Income category", async () => {
    const r = await addQuickTransaction(sb, { amount: "5000", categoryId: cats["Income"], note: "Salary" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { data } = await sb.from("transactions").select("*").eq("id", r.id).single();
    expect(data!.kind).toBe("income");
    expect(data!.merchant).toBe("Salary");
    expect(data!.note).toBe("Salary");
  });

  it("returns an error for a category that is not the user's", async () => {
    const before = await count();
    const r = await addQuickTransaction(sb, { amount: "10", categoryId: "00000000-0000-0000-0000-000000000000" });
    expect(r.ok).toBe(false);
    expect(await count()).toBe(before);
  });
});

describe("reads and delete", () => {
  it("lastUsedCategoryIds returns the most recent category first, distinct", async () => {
    await addQuickTransaction(sb, { amount: "10", categoryId: cats["Bills"] });
    await new Promise((r) => setTimeout(r, 20));
    await addQuickTransaction(sb, { amount: "20", categoryId: cats["Shopping"] });
    await new Promise((r) => setTimeout(r, 20));
    await addQuickTransaction(sb, { amount: "30", categoryId: cats["Bills"] });
    const ids = await lastUsedCategoryIds(sb, 3);
    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe(cats["Bills"]);
    expect(ids[1]).toBe(cats["Shopping"]);
    expect(new Set(ids).size).toBe(3);
  });

  it("listTransactions filters by date range and maps to Tx", async () => {
    const txs = await listTransactions(sb, "2026-12-09", "2026-12-09");
    expect(txs.length).toBeGreaterThan(0);
    expect(txs.every((t) => t.date === "2026-12-09")).toBe(true);
    expect(typeof txs[0].amountPaise).toBe("number");
  });

  it("listCategories and listBudgets map rows", async () => {
    expect(Object.keys(cats)).toHaveLength(11);
    expect(await listBudgets(sb)).toEqual([]);
  });

  it("deleteTransaction removes the row", async () => {
    const r = await addQuickTransaction(sb, { amount: "77", categoryId: cats["Other"] });
    if (!r.ok) throw new Error(r.error);
    expect(await deleteTransaction(sb, r.id, "quick")).toBe(true);
    const { data } = await sb.from("transactions").select("id").eq("id", r.id);
    expect(data).toEqual([]);
  });

  it("deleteTransaction reports 0 rows deleted for a missing id or a non-matching source", async () => {
    expect(await deleteTransaction(sb, "00000000-0000-0000-0000-000000000000")).toBe(false);
    const r = await addQuickTransaction(sb, { amount: "5", categoryId: cats["Other"] });
    if (!r.ok) throw new Error(r.error);
    expect(await deleteTransaction(sb, r.id, "email")).toBe(false);
    const { data } = await sb.from("transactions").select("id").eq("id", r.id);
    expect(data).toHaveLength(1);
  });
});

describe("email-aware helpers", () => {
  async function emailTx(over: Record<string, unknown> = {}) {
    const { data, error } = await admin
      .from("transactions")
      .insert({
        user_id: userId,
        occurred_on: "2026-12-05",
        amount_paise: 50000,
        counted_paise: 50000,
        kind: "spend",
        merchant: "Swiggy",
        merchant_key: "swiggy",
        category_id: cats["Other"],
        source: "email",
        needs_check: true,
        ...over,
      })
      .select("id")
      .single();
    if (error) throw error;
    return data.id as string;
  }

  it("markTransfer turns a spend into a transfer that stops counting", async () => {
    const id = await emailTx();
    const month = { year: 2026, month: 12 };
    const before = spentInMonth(await listTransactions(sb, "2026-12-05", "2026-12-05"), month);
    await markTransfer(sb, id);
    const after = await listTransactions(sb, "2026-12-05", "2026-12-05");
    const row = after.find((t) => t.id === id)!;
    expect(row.kind).toBe("transfer");
    expect(row.countedPaise).toBe(0);
    expect(spentInMonth(after, month)).toBe(before - 50000);
  });

  it("markTransfer works on a quick-add row and on money in, and rejects missing rows", async () => {
    const q = await addQuickTransaction(sb, { amount: "40", categoryId: cats["Other"] });
    if (!q.ok) throw new Error(q.error);
    await markTransfer(sb, q.id);
    expect((await sb.from("transactions").select("kind, counted_paise").eq("id", q.id).single()).data).toEqual({
      kind: "transfer",
      counted_paise: 0,
    });
    const inc = await emailTx({ kind: "income", merchant: "Salary", merchant_key: "salary" });
    await markTransfer(sb, inc);
    expect((await sb.from("transactions").select("kind").eq("id", inc).single()).data!.kind).toBe("transfer");
    await expect(markTransfer(sb, "00000000-0000-0000-0000-000000000000")).rejects.toThrow();
  });

  it("confirmTransaction clears needs_check", async () => {
    const id = await emailTx();
    await confirmTransaction(sb, id);
    expect((await sb.from("transactions").select("needs_check").eq("id", id).single()).data!.needs_check).toBe(false);
  });

  it("getTransactionEmails returns linked emails for own tx only; getRefundRows finds refund rows", async () => {
    const id = await emailTx();
    const mail = await admin
      .from("processed_emails")
      .insert({ user_id: userId, gmail_id: `g-${run}-1`, sender: "orders@swiggy.in", subject: "Your order", received_on: "2026-12-05", excerpt: "Total Rs 500", status: "transaction" })
      .select("id")
      .single();
    await admin.from("transaction_emails").insert({ user_id: userId, transaction_id: id, email_id: mail.data!.id });
    expect(await getTransactionEmails(sb, id)).toEqual([
      { sender: "orders@swiggy.in", subject: "Your order", date: "2026-12-05", excerpt: "Total Rs 500" },
    ]);

    const other = await admin.auth.admin.createUser({ email: `other-${run}@tally.test`, password, email_confirm: true });
    const osb = createClient(env.url, env.anon, { auth: { persistSession: false } });
    await osb.auth.signInWithPassword({ email: `other-${run}@tally.test`, password });
    expect(await getTransactionEmails(osb, id)).toEqual([]);
    await expect(markTransfer(osb, id)).rejects.toThrow();
    await admin.auth.admin.deleteUser(other.data.user!.id);

    const refund = await emailTx({ kind: "refund", refund_of: id, merchant: "Swiggy refund", needs_check: false });
    const rows = await getRefundRows(sb, id);
    expect(rows.map((r) => r.id)).toEqual([refund]);
  });

  it("markTransfer rejects a matched refund and cashback, allows an unmatched refund", async () => {
    const orig = await emailTx({ status: "refunded", counted_paise: 0, needs_check: false });
    const matched = await emailTx({ kind: "refund", refund_of: orig, counted_paise: 0, needs_check: false });
    await expect(markTransfer(sb, matched)).rejects.toThrow("Only spends and money in can be marked as a transfer.");
    expect((await sb.from("transactions").select("kind").eq("id", matched).single()).data!.kind).toBe("refund");
    const o = (await sb.from("transactions").select("status, counted_paise").eq("id", orig).single()).data!;
    expect(o).toEqual({ status: "refunded", counted_paise: 0 });

    const cb = await emailTx({ kind: "cashback", counted_paise: 0, needs_check: false });
    await expect(markTransfer(sb, cb)).rejects.toThrow("Only spends and money in can be marked as a transfer.");
    expect((await sb.from("transactions").select("kind").eq("id", cb).single()).data!.kind).toBe("cashback");

    const loose = await emailTx({ kind: "refund", counted_paise: 0 });
    await markTransfer(sb, loose);
    expect((await sb.from("transactions").select("kind").eq("id", loose).single()).data!.kind).toBe("transfer");
  });

  it("confirmTransaction cannot touch another user's row", async () => {
    const id = await emailTx();
    const other = await admin.auth.admin.createUser({ email: `other2-${run}@tally.test`, password, email_confirm: true });
    const osb = createClient(env.url, env.anon, { auth: { persistSession: false } });
    await osb.auth.signInWithPassword({ email: `other2-${run}@tally.test`, password });
    await expect(confirmTransaction(osb, id)).rejects.toThrow();
    expect((await sb.from("transactions").select("needs_check").eq("id", id).single()).data!.needs_check).toBe(true);
    await admin.auth.admin.deleteUser(other.data.user!.id);
  });
});

describe("editTransaction and deleting email entries", () => {
  const NOW = new Date("2026-12-11T06:00:00Z");
  async function emailRow(over: Record<string, unknown> = {}) {
    const { data, error } = await admin.from("transactions").insert({
      user_id: userId, occurred_on: "2026-12-05", amount_paise: 100000, counted_paise: 100000, kind: "spend", status: "active",
      merchant: "UPI-XYZ", merchant_key: "upi-xyz", category_id: cats["Other"], source: "email", needs_check: true, check_reason: "Not sure", ...over,
    }).select("id").single();
    if (error) throw error;
    return data.id as string;
  }
  const row = async (id: string) =>
    (await admin.from("transactions").select("merchant, merchant_key, amount_paise, counted_paise, occurred_on, needs_check, check_reason").eq("id", id).single()).data;

  it("changes shop, amount and date, and clears the not-sure flag", async () => {
    const id = await emailRow();
    await editTransaction(sb, id, { merchant: "  Croma  Store ", amount: "₹1,234.50", date: "2026-12-04" }, NOW);
    expect(await row(id)).toEqual({
      merchant: "Croma Store", merchant_key: "cromastore", amount_paise: 123450, counted_paise: 123450, occurred_on: "2026-12-04", needs_check: false, check_reason: null,
    });
  });
  it("a partly refunded purchase keeps its refund taken off; a transfer still counts nothing", async () => {
    const part = await emailRow({ counted_paise: 70000 });
    await editTransaction(sb, part, { merchant: "Myntra", amount: "1200", date: "2026-12-05" }, NOW);
    expect((await row(part))!.counted_paise).toBe(90000);
    const tr = await emailRow({ kind: "transfer", counted_paise: 0 });
    await editTransaction(sb, tr, { merchant: "My HDFC", amount: "500", date: "2026-12-05" }, NOW);
    expect((await row(tr))!.counted_paise).toBe(0);
  });
  it("refuses an empty name, a bad amount and a future date, changing nothing", async () => {
    const id = await emailRow();
    await expect(editTransaction(sb, id, { merchant: " ", amount: "10", date: "2026-12-05" }, NOW)).rejects.toThrow("Give it a shop or person name.");
    await expect(editTransaction(sb, id, { merchant: "A", amount: "abc", date: "2026-12-05" }, NOW)).rejects.toThrow();
    await expect(editTransaction(sb, id, { merchant: "A", amount: "10", date: "2026-12-12" }, NOW)).rejects.toThrow("The date can't be in the future.");
    expect((await row(id))!.merchant).toBe("UPI-XYZ");
  });
  it("another user's entry cannot be edited", async () => {
    const other = await admin.auth.admin.createUser({ email: `other-${Date.now()}@example.com`, email_confirm: true });
    const { data: oc } = await admin.from("categories").select("id").eq("user_id", other.data.user!.id).eq("name", "Other").single();
    const { data: theirs } = await admin.from("transactions").insert({
      user_id: other.data.user!.id, occurred_on: "2026-12-05", amount_paise: 100, counted_paise: 100, kind: "spend", status: "active",
      merchant: "Theirs", category_id: oc!.id, source: "email", needs_check: false,
    }).select("id").single();
    await expect(editTransaction(sb, theirs!.id, { merchant: "Mine", amount: "1", date: "2026-12-05" }, NOW)).rejects.toThrow("That entry is gone.");
    await admin.auth.admin.deleteUser(other.data.user!.id);
  });
  it("an email entry can be deleted; the email stays marked as read", async () => {
    const id = await emailRow();
    const { data: pe } = await admin.from("processed_emails").insert({
      user_id: userId, gmail_id: `del-${Date.now()}`, sender: "a@b.in", subject: "s", received_on: "2026-12-05", status: "transaction",
    }).select("id").single();
    await admin.from("transaction_emails").insert({ user_id: userId, transaction_id: id, email_id: pe!.id });
    expect(await deleteTransaction(sb, id)).toBe(true);
    expect((await admin.from("transactions").select("id").eq("id", id)).data).toEqual([]);
    expect((await admin.from("processed_emails").select("id").eq("id", pe!.id)).data).toHaveLength(1);
  });
});
