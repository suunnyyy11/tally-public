import { afterAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import { markTransfer, unmarkTransfer } from "../../src/lib/data/transactions";
import { listCategories } from "../../src/lib/data/categories";
import { pairTransfers } from "../../src/lib/ingest/pair";
import { merchantKey } from "../../src/lib/merchant";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
let n = 0;
const users: string[] = [];

async function newUser(): Promise<{ userId: string; sb: SupabaseClient; cats: Record<string, string> }> {
  const email = `xfer-${run}-${n++}@tally.test`;
  const password = `pw-${run}-Test!`;
  const u = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (u.error) throw u.error;
  users.push(u.data.user.id);
  const sb = createClient(env.url, env.anon, { auth: { persistSession: false } });
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  const cats = Object.fromEntries((await listCategories(sb)).map((c) => [c.name, c.id]));
  return { userId: u.data.user.id, sb, cats };
}

/** One row read from one email by `sender`. */
async function row(userId: string, cat: string, kind: "spend" | "income", date: string, paise: number, merchant: string, sender: string) {
  const t = await admin
    .from("transactions")
    .insert({
      user_id: userId, occurred_on: date, amount_paise: paise, counted_paise: paise, kind, status: "active",
      merchant, merchant_key: merchantKey(merchant), category_id: cat, source: "email", needs_check: false,
    })
    .select("id")
    .single();
  if (t.error) throw t.error;
  const e = await admin
    .from("processed_emails")
    .insert({ user_id: userId, gmail_id: `g-${run}-${n++}`, sender, status: "transaction" })
    .select("id")
    .single();
  if (e.error) throw e.error;
  const l = await admin.from("transaction_emails").insert({ user_id: userId, transaction_id: t.data.id, email_id: e.data.id });
  if (l.error) throw l.error;
  return t.data.id as string;
}

async function get(id: string) {
  const { data } = await admin.from("transactions").select("kind, counted_paise, transfer_side, transfer_pair, no_pair").eq("id", id).single();
  return data!;
}

afterAll(async () => {
  for (const id of users) await admin.auth.admin.deleteUser(id);
});

const HDFC = "HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>";
const AXIS = "Axis Bank Alerts <alerts@axis.bank.in>";

describe("pairing moves between your own accounts", () => {
  it("money out of HDFC and the same amount into Axis the next day become one transfer", async () => {
    const { userId, cats } = await newUser();
    const out = await row(userId, cats["Other"], "spend", "2026-11-03", 800000, "Unknown", HDFC);
    const inn = await row(userId, cats["Income"], "income", "2026-11-04", 800000, "Unknown", AXIS);
    const shop = await row(userId, cats["Groceries"], "spend", "2026-11-03", 50000, "Zepto", HDFC);
    expect(await pairTransfers(admin, userId, "2026-10-01")).toBe(1);
    expect(await get(out)).toMatchObject({ kind: "transfer", counted_paise: 0, transfer_side: "out", transfer_pair: inn });
    expect(await get(inn)).toMatchObject({ kind: "transfer", counted_paise: 0, transfer_side: "in", transfer_pair: out });
    expect(await get(shop)).toMatchObject({ kind: "spend" });
    expect(await pairTransfers(admin, userId, "2026-10-01")).toBe(0); // running again changes nothing
  });

  it("a shop purchase is never paired, even when the same amount arrives", async () => {
    const { userId, cats } = await newUser();
    const shop = await row(userId, cats["Shopping"], "spend", "2026-11-03", 120000, "Myntra", HDFC);
    await row(userId, cats["Income"], "income", "2026-11-03", 120000, "Unknown", AXIS);
    expect(await pairTransfers(admin, userId, "2026-10-01")).toBe(0);
    expect(await get(shop)).toMatchObject({ kind: "spend" });
  });

  it("'Not a transfer' puts both halves back and they are never paired again", async () => {
    const { userId, sb, cats } = await newUser();
    const out = await row(userId, cats["People"], "spend", "2026-11-05", 300000, "Ravi Kumar", HDFC);
    const inn = await row(userId, cats["Income"], "income", "2026-11-05", 300000, "Unknown", AXIS);
    await pairTransfers(admin, userId, "2026-10-01");
    await unmarkTransfer(sb, inn);
    expect(await get(out)).toMatchObject({ kind: "spend", counted_paise: 300000, transfer_side: null, no_pair: true });
    expect(await get(inn)).toMatchObject({ kind: "income", counted_paise: 300000, transfer_side: null, no_pair: true });
    expect(await pairTransfers(admin, userId, "2026-10-01")).toBe(0);
  });
});

describe("'always a transfer' for your own account", () => {
  it("marks money in as a transfer and turns the payee's other rows into transfers too", async () => {
    const { userId, sb, cats } = await newUser();
    const a = await row(userId, cats["People"], "spend", "2026-11-01", 500000, "Asha Verma", HDFC);
    const b = await row(userId, cats["Income"], "income", "2026-11-10", 200000, "Asha Verma", AXIS);
    const other = await row(userId, cats["People"], "spend", "2026-11-11", 10000, "Ravi Kumar", HDFC);
    expect(await markTransfer(sb, b, true)).toBe(1);
    expect(await get(b)).toMatchObject({ kind: "transfer", transfer_side: "in" });
    expect(await get(a)).toMatchObject({ kind: "transfer", transfer_side: "out", counted_paise: 0 });
    expect(await get(other)).toMatchObject({ kind: "spend" });
    const rules = await sb.from("own_accounts").select("merchant_key");
    expect(rules.data).toEqual([{ merchant_key: merchantKey("Asha Verma") }]);

    await unmarkTransfer(sb, a); // and undo forgets the account
    expect((await sb.from("own_accounts").select("merchant_key")).data).toEqual([]);
  });

  it("an unnamed payee cannot be remembered", async () => {
    const { userId, sb, cats } = await newUser();
    const x = await row(userId, cats["Income"], "income", "2026-11-01", 100000, "Unknown", AXIS);
    await expect(markTransfer(sb, x, true)).rejects.toThrow(/named payee/);
  });

  it("one user cannot see or add another's own accounts", async () => {
    const a = await newUser();
    const b = await newUser();
    await a.sb.from("own_accounts").insert({ user_id: a.userId, merchant_key: "me" });
    expect((await b.sb.from("own_accounts").select("*")).data).toEqual([]);
    const bad = await b.sb.from("own_accounts").insert({ user_id: a.userId, merchant_key: "x" });
    expect(bad.error).not.toBeNull();
  });
});
