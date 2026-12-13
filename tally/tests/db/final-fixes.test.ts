import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { env } from "./env";
import type { Extraction, Extractor } from "../../src/lib/ingest/extract";
import type { GmailSource } from "../../src/lib/ingest/gmail";
import { GmailConfigError } from "../../src/lib/ingest/gmail";
import type { RawEmail } from "../../src/lib/ingest/types";
import { applyOne, loadIngestContext, syncUser } from "../../src/lib/ingest/sync";
import { ingestSms, createSmsToken, smsMessageId } from "../../src/lib/ingest/sms";
import { purgeStalePending } from "../../src/lib/ingest/pending";
import { setDailyDepsForTest, setSmsDepsForTest, type DailyRuntime } from "../../src/lib/ingest/runtime";
import { saveGmailConnection } from "../../src/lib/data/gmail";
import { markTransfer } from "../../src/lib/data/transactions";
import { runDailyJobs } from "../../src/lib/jobs/daily";
import { POST as smsPOST } from "../../src/app/api/ingest/sms/route";
import { POST as dailyPOST } from "../../src/app/api/cron/daily/route";
import type { RecapWriter } from "../../src/lib/recap/writer";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const created: string[] = [];
let n = 0;

beforeAll(() => {
  process.env.TALLY_TOKEN_KEY = process.env.TALLY_TOKEN_KEY || randomBytes(32).toString("base64");
});
afterEach(async () => {
  setSmsDepsForTest(null);
  setDailyDepsForTest(null);
  for (const id of created.splice(0)) await admin.auth.admin.deleteUser(id);
});

async function newUser(connect = false): Promise<string> {
  const u = await admin.auth.admin.createUser({ email: `final-${run}-${n++}@tally.test`, password, email_confirm: true });
  if (u.error) throw u.error;
  created.push(u.data.user.id);
  if (connect) await saveGmailConnection(admin, u.data.user.id, "1//r", "u@gmail.com");
  return u.data.user.id;
}
async function signedIn(userId: string): Promise<SupabaseClient> {
  const { data } = await admin.auth.admin.getUserById(userId);
  const c = createClient(env.url, env.anon, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email: data.user!.email!, password });
  if (error) throw error;
  return c;
}
async function txs(userId: string) {
  const { data, error } = await admin.from("transactions").select("*").eq("user_id", userId).order("created_at");
  if (error) throw error;
  return data!;
}
async function processed(userId: string) {
  const { data, error } = await admin.from("processed_emails").select("*").eq("user_id", userId);
  if (error) throw error;
  return data!;
}
async function lastSynced(userId: string) {
  const { data } = await admin.from("gmail_connections").select("last_synced_at").eq("user_id", userId).single();
  return data!.last_synced_at as string | null;
}
const pending = async (u: string) => (await admin.from("sms_pending").select("*").eq("user_id", u)).data!;

const ex = (over: Partial<Extraction>): Extraction => ({
  is_money_event: true, kind: "debit", amount_rupees: 486, date: "2026-10-12", merchant: "Swiggy", category: "Food delivery",
  payment_method: null, last4: null, order_ref: null, to_person: false, recurring: false, cycle: "none",
  next_renewal: null, trial_ends: null, confidence: "high", ...over,
});
const email = (id: string, from: string, date: string, text: string, subject = "Alert"): RawEmail => ({ gmailId: id, from, subject, date, text, html: null });

function mailbox(emails: RawEmail[]): GmailSource {
  return {
    async listIds() {
      return [...emails].sort((a, b) => b.date.localeCompare(a.date) || b.gmailId.localeCompare(a.gmailId)).map((e) => e.gmailId);
    },
    async get(id) {
      return emails.find((e) => e.gmailId === id)!;
    },
  };
}
const byId = (m: Record<string, Extraction>): Extractor => ({ async extract(e) { return m[e.gmailId] ?? null; } });
const sync = (u: string, emails: RawEmail[], m: Record<string, Extraction>, extra: Record<string, unknown> = {}) =>
  syncUser({ admin, userId: u, gmail: mailbox(emails), extractor: byId(m), today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z", ...extra });

const NOW = new Date("2026-10-12T16:00:00.000Z");
const smsDeps = (extractor: Extractor, over: Record<string, unknown> = {}) => ({ admin, extractor, now: () => NOW, sleep: async () => {}, ...over });

const BANK = "HDFC Bank InstaAlerts <alerts@hdfcbank.net>";
const SWIGGY = "Swiggy <noreply@swiggy.in>";

describe("C1: bank/UPI refs never block the merchant receipt merge", () => {
  const bankText = "Rs 486.00 debited from A/c XX1234 to SWIGGY on 12-10-26. UPI Ref No 634512345678.";
  const bank = email("b1", BANK, "2026-10-12", bankText);
  const receipt = email("r1", SWIGGY, "2026-10-12", "Your order SW-84213907 total Rs 486", "Your Swiggy order");

  it("bank alert with the UPI ref as order_ref, then the Swiggy receipt -> one transaction with both refs", async () => {
    const u = await newUser(true);
    const r = await sync(u, [bank, receipt], {
      b1: ex({ order_ref: "634512345678" }),
      r1: ex({ kind: "receipt", order_ref: "SW-84213907" }),
    });
    expect(r).toMatchObject({ added: 1, linked: 1 });
    const rows = await txs(u);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ order_ref: "SW-84213907", upi_ref: "634512345678", counted_paise: 48600 });
  });

  it("SMS (ref R) -> bank email (ref R as order_ref) -> receipt: one transaction with both refs", async () => {
    const u = await newUser(true);
    const sms = "Rs 486.00 debited from A/c XX1234 to SWIGGY via UPI. UPI Ref 634512345678";
    expect((await ingestSms(smsDeps({ async extract() { return ex({}); } }), u, sms, "2026-10-12T15:00:00Z")).kind).toBe("logged");
    await sync(u, [bank], { b1: ex({ order_ref: "634512345678" }) });
    await syncUser({ admin, userId: u, gmail: mailbox([receipt]), extractor: byId({ r1: ex({ kind: "receipt", order_ref: "SW-84213907" }) }), today: "2026-10-13", nowIso: "2026-10-13T09:00:00.000Z" });
    const rows = await txs(u);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ order_ref: "SW-84213907", upi_ref: "634512345678" });
    const links = await admin.from("transaction_emails").select("email_id").eq("transaction_id", rows[0].id);
    expect(links.data).toHaveLength(3);
  });

  it("the bank email first, then the SMS with the same ref: the SMS links (not dropped as a duplicate)", async () => {
    const u = await newUser(true);
    await sync(u, [bank], { b1: ex({ order_ref: "634512345678" }) });
    const sms = "Rs 486.00 debited from A/c XX1234 to SWIGGY via UPI. UPI Ref 634512345678";
    expect(await ingestSms(smsDeps({ async extract() { return ex({}); } }), u, sms, "2026-10-12T15:00:00Z")).toMatchObject({ kind: "logged", linked: 1 });
    expect(await txs(u)).toHaveLength(1);
  });

  it("two bank alerts with different refs, same amount and day -> two transactions", async () => {
    const u = await newUser(true);
    const b2 = email("b2", BANK, "2026-10-12", "Rs 486.00 debited from A/c XX1234 to SWIGGY on 12-10-26. UPI Ref No 634512340000.");
    await sync(u, [bank, b2], { b1: ex({ order_ref: "634512345678" }), b2: ex({ order_ref: "634512340000" }) });
    const rows = await txs(u);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.upi_ref).sort()).toEqual(["634512340000", "634512345678"]);
    expect(rows.every((r) => r.order_ref === null)).toBe(true);
  });
});

describe("I2: a second source never undoes 'Just a transfer'", () => {
  it("SMS -> marked as a transfer -> bank email: still one row, still a transfer, spent unchanged", async () => {
    const u = await newUser(true);
    const sms = "Rs 486.00 debited from A/c XX1234 to SWIGGY via UPI. UPI Ref 634512345678";
    await ingestSms(smsDeps({ async extract() { return ex({}); } }), u, sms, "2026-10-12T15:00:00Z");
    const [row] = await txs(u);
    await markTransfer(admin, row.id);
    const bank = email("b1", BANK, "2026-10-12", "Rs 486.00 debited from A/c XX1234 to SWIGGY.");
    const r = await sync(u, [bank], { b1: ex({}) });
    expect(r).toMatchObject({ added: 0, linked: 1 });
    const rows = await txs(u);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "transfer", counted_paise: 0 });
  });
});

describe("I3: an SMS is never lost when the extractor hangs", () => {
  const A = "Rs 111.00 debited from A/c XX1234 to ALPHA via UPI. UPI Ref 634500010001";
  it("the SMS is saved to sms_pending before extraction; a hang past the budget leaves it queued (202)", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    const hang: Extractor = { extract: () => new Promise(() => {}) };
    setSmsDepsForTest({ admin: () => admin, extractor: () => hang, now: () => NOW, sleep: async () => {}, budgetMs: 200 });
    const started = Date.now();
    const res = await smsPOST(new Request("http://x/api/ingest/sms", {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${t}` },
      body: JSON.stringify({ text: A, receivedAt: "2026-10-12T15:00:00Z" }),
    }));
    expect(res.status).toBe(202);
    expect(Date.now() - started).toBeLessThan(5000);
    expect((await pending(u)).map((p) => p.text)).toEqual([A]);
    expect(await txs(u)).toHaveLength(0);
  });

  it("success removes the pending row and returns logged", async () => {
    const u = await newUser();
    expect(await ingestSms(smsDeps({ async extract() { return ex({ amount_rupees: 111, merchant: "Alpha" }); } }), u, A, "2026-10-12T15:00:00Z")).toMatchObject({ kind: "logged" });
    expect(await pending(u)).toHaveLength(0);
  });
});

describe("I4: first-sync size and deadline", () => {
  it("more than 500 listed ids are all processed", async () => {
    const u = await newUser(true);
    const emails = Array.from({ length: 520 }, (_, i) => email(`n${String(i).padStart(4, "0")}`, "news@x.in", "2026-10-01", "Sale"));
    const none = ex({ is_money_event: false, kind: "none", amount_rupees: null });
    const r = await syncUser({ admin, userId: u, gmail: mailbox(emails), extractor: { async extract() { return none; } }, today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z" });
    expect(r.processed).toBe(520);
    expect(await processed(u)).toHaveLength(520);
  }, 120_000);

  it("stops cleanly at the deadline, keeps the sync point before the remaining emails, and the next run finishes", async () => {
    const u = await newUser(true);
    const days = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05"];
    const emails = days.map((d, i) => email(`d${i}`, `shop${i}@x.in`, d, `Paid Rs ${100 + i}`));
    const m = Object.fromEntries(days.map((d, i) => [`d${i}`, ex({ amount_rupees: 100 + i, date: d, merchant: `Shop${i}` })]));
    let t = 0;
    const slow: Extractor = { async extract(e) { t += 10_000; return m[e.gmailId]; } };
    const r1 = await syncUser({ admin, userId: u, gmail: mailbox(emails), extractor: slow, today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z", deadlineMs: 25_000, clock: () => t });
    expect(r1.processed).toBe(3);
    const point = await lastSynced(u);
    expect(point).not.toBeNull();
    expect(new Date(point!).getTime()).toBeLessThan(new Date("2026-10-04T00:00:00+05:30").getTime());
    const r2 = await syncUser({ admin, userId: u, gmail: mailbox(emails), extractor: byId(m), today: "2026-10-13", nowIso: "2026-10-13T09:00:00.000Z" });
    expect(r2.processed).toBe(2);
    expect(await txs(u)).toHaveLength(5);
    expect(await lastSynced(u)).toBe("2026-10-13T09:00:00+00:00");
  });

  it("a Google config error (invalid_client) is thrown, not an expiry, and never marks emails failed", async () => {
    const u = await newUser(true);
    const gmail: GmailSource = { async listIds() { return ["c1"]; }, async get() { throw new GmailConfigError("Google token request rejected (401 invalid_client)", 401); } };
    await expect(syncUser({ admin, userId: u, gmail, extractor: byId({}), today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z" })).rejects.toBeInstanceOf(GmailConfigError);
    const { data } = await admin.from("gmail_connections").select("status").eq("user_id", u).single();
    expect(data!.status).toBe("connected");
    expect(await processed(u)).toHaveLength(0);
  });
});

describe("I5: poison emails", () => {
  it("NUL and lone surrogates in the subject, sender and body are stored cleanly and the sync advances", async () => {
    const u = await newUser(true);
    const bad: RawEmail = {
      gmailId: "p1", from: "Shop\u0000 <a@b.in>", subject: "Paid\u0000 \uD800 now", date: "2026-10-05",
      text: "", html: `<p>Paid&#0; Rs 50&#xD800; ${"a".repeat(296)}😀 tail</p>`,
    };
    const r = await sync(u, [bad], { p1: ex({ amount_rupees: 50, date: "2026-10-05", merchant: "Shop\u0000\uD800" }) });
    expect(r.error).toBeUndefined();
    const [pe] = await processed(u);
    expect(pe.status).toBe("transaction");
    expect(pe.subject).toBe("Paid � now");
    expect(pe.sender).toBe("Shop <a@b.in>");
    expect(pe.excerpt).toBeNull();
    expect(await lastSynced(u)).toBe("2026-10-13T08:00:00+00:00");
  });

  it("a Postgres 22P05/22021 on save is deterministic: the email is recorded failed, not retried forever", async () => {
    const u = await newUser(true);
    const failing = new Proxy(admin, {
      get: (target, prop) => (prop === "from"
        ? (tbl: string) => (tbl === "transactions"
          ? Object.assign(target.from(tbl), { insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { code: "22P05", message: "unsupported Unicode escape sequence" } }) }) }) })
          : target.from(tbl))
        : Reflect.get(target, prop)),
    }) as SupabaseClient;
    const e1 = email("q1", "a@b.in", "2026-10-05", "Paid Rs 50");
    const r = await syncUser({ admin: failing, userId: u, gmail: mailbox([e1]), extractor: byId({ q1: ex({ amount_rupees: 50, date: "2026-10-05" }) }), today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z" });
    expect(r.processed).toBe(1);
    const pe = await processed(u);
    expect(pe).toHaveLength(1);
    expect(pe[0].status).toBe("failed");
    expect(await lastSynced(u)).toBe("2026-10-13T08:00:00+00:00");
  });
});

describe("undo uses compare-and-set", () => {
  it("a user edit landing between the apply and the undo survives", async () => {
    const u = await newUser(true);
    const other = (await admin.from("categories").select("id").eq("user_id", u).eq("name", "Other").single()).data!.id;
    const { data: orig } = await admin.from("transactions").insert({
      user_id: u, occurred_on: "2026-10-10", amount_paise: 199900, counted_paise: 199900, kind: "spend", merchant: "Myntra",
      merchant_key: "myntra", category_id: other, source: "email",
    }).select("id").single();
    const ctx = await loadIngestContext(admin, u, "2026-04-01", "2027-04-01");
    // processed_emails insert fails, after the user marked the original as a transfer in another tab
    const racing = new Proxy(admin, {
      get: (target, prop) => (prop === "from"
        ? (tbl: string) => (tbl === "processed_emails"
          ? { insert: () => ({ select: () => ({ single: async () => {
            await markTransfer(admin, orig!.id);
            return { data: null, error: { code: "08006", message: "connection lost" } };
          } }) }) }
          : target.from(tbl))
        : Reflect.get(target, prop)),
    }) as SupabaseClient;
    const refund = email("rf1", "Myntra <x@myntra.com>", "2026-10-15", "Refund of Rs 400 processed");
    await expect(applyOne({ ...ctx, admin: racing }, refund, "Refund of Rs 400", ex({ kind: "refund", amount_rupees: 400, date: "2026-10-15", merchant: "Myntra" }))).rejects.toBeTruthy();
    const rows = await txs(u);
    expect(rows).toHaveLength(1); // the refund row was undone
    expect(rows[0]).toMatchObject({ id: orig!.id, kind: "transfer", counted_paise: 0 }); // the user's edit stands
  });
});

describe("refund_of stays within one user", () => {
  it("a signed-in user cannot point refund_of at another user's transaction", async () => {
    const a = await newUser();
    const b = await newUser();
    const catOf = async (u: string) => (await admin.from("categories").select("id").eq("user_id", u).eq("name", "Other").single()).data!.id;
    const { data: bRow } = await admin.from("transactions").insert({
      user_id: b, occurred_on: "2026-10-10", amount_paise: 1000, counted_paise: 1000, kind: "spend", merchant: "X", category_id: await catOf(b), source: "quick",
    }).select("id").single();
    const sa = await signedIn(a);
    const aCat = await catOf(a);
    const ins = await sa.from("transactions").insert({
      user_id: a, occurred_on: "2026-10-11", amount_paise: 1000, counted_paise: 0, kind: "refund", merchant: "X", category_id: aCat, source: "quick", refund_of: bRow!.id,
    });
    expect(ins.error).not.toBeNull();
    const { data: aRow } = await sa.from("transactions").insert({
      user_id: a, occurred_on: "2026-10-11", amount_paise: 1000, counted_paise: 1000, kind: "spend", merchant: "Y", category_id: aCat, source: "quick",
    }).select("id").single();
    const upd = await sa.from("transactions").update({ refund_of: bRow!.id }).eq("id", aRow!.id);
    expect(upd.error).not.toBeNull();
    // the owner's own link still works
    const { data: aRefund, error } = await admin.from("transactions").insert({
      user_id: a, occurred_on: "2026-10-12", amount_paise: 500, counted_paise: 0, kind: "refund", merchant: "Y", category_id: aCat, source: "email", refund_of: aRow!.id,
    }).select("id").single();
    expect(error).toBeNull();
    expect(aRefund).toBeTruthy();
  });
});

describe("SMS re-forwarded across IST midnight without a UPI ref", () => {
  it("the same text received the next day is a duplicate", async () => {
    const u = await newUser();
    const text = "Rs 75.00 debited from A/c XX1234 to CHAIPOINT via UPI.";
    const calls = { n: 0 };
    const extractor: Extractor = { async extract() { calls.n++; return ex({ amount_rupees: 75, merchant: "Chaipoint" }); } };
    expect((await ingestSms(smsDeps(extractor), u, text, "2026-10-12T18:00:00Z")).kind).toBe("logged"); // 23:30 IST 12 Oct
    expect(await ingestSms(smsDeps(extractor), u, text, "2026-10-12T18:40:00Z")).toEqual({ kind: "ignored", reason: "duplicate" }); // 00:10 IST 13 Oct
    expect(calls.n).toBe(1);
    expect(await txs(u)).toHaveLength(1);
    expect(smsMessageId(text, "2026-10-12")).not.toBe(smsMessageId(text, "2026-10-13"));
  });
});

const writer: RecapWriter = { write: async (d) => `Wording for ${d.period} ${d.start}.` };
const at = (date: string, hour = 12) => new Date(`${date}T${String(hour).padStart(2, "0")}:00:00+05:30`);

describe("daily: recap catch-up and queue purge", () => {
  it("after a 3-week gap creates each missing weekly recap (up to 8) and is idempotent", async () => {
    const u = await newUser();
    const food = (await admin.from("categories").select("id").eq("user_id", u).eq("name", "Food delivery").single()).data!.id;
    for (const d of ["2026-11-02", "2026-11-10", "2026-11-17", "2026-11-24"]) {
      await admin.from("transactions").insert({ user_id: u, occurred_on: d, amount_paise: 10000, counted_paise: 10000, kind: "spend", merchant: "Cafe", category_id: food, source: "email" });
    }
    await runDailyJobs({ admin, userId: u, today: "2026-11-10", writer, now: () => at("2026-11-10") }); // writes week of 2 Nov
    // no runs for three weeks
    const r = await runDailyJobs({ admin, userId: u, today: "2026-12-02", writer, now: () => at("2026-12-02") });
    const { data } = await admin.from("recaps").select("period, period_start").eq("user_id", u).order("period_start");
    const weeks = data!.filter((x) => x.period === "week").map((x) => x.period_start);
    expect(weeks).toEqual(["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23"]);
    expect(data!.filter((x) => x.period === "month").map((x) => x.period_start)).toEqual(["2026-11-01"]);
    expect(r.recaps).toBe(4);
    const again = await runDailyJobs({ admin, userId: u, today: "2026-12-02", writer, now: () => at("2026-12-02") });
    expect(again.recaps).toBe(0);
  });

  it("purges sms_pending rows older than 14 days, in the daily job too", async () => {
    const u = await newUser();
    // An early "now", so the global purge cannot touch rows other test files create concurrently.
    const now = new Date("2026-06-13T15:30:00.000Z");
    const ago = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
    await admin.from("sms_pending").insert([
      { user_id: u, msg_id: "sms:old", text: "old", received_on: "2026-05-20", created_at: ago(15) },
      { user_id: u, msg_id: "sms:new", text: "new", received_on: "2026-06-01", created_at: ago(13) },
    ]);
    expect(await purgeStalePending(admin, now)).toBeGreaterThanOrEqual(1);
    expect((await pending(u)).map((p) => p.msg_id)).toEqual(["sms:new"]);

    // The cron calls the purge with its clock (a spy here: a real purge would race other test files' rows).
    const prev = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "s";
    const purgeSms = vi.fn(async () => 0);
    const rt: DailyRuntime = { admin: () => admin, userIds: async () => [], writer: () => writer, now: () => now, drainSms: vi.fn(async () => {}), purgeSms };
    setDailyDepsForTest(rt);
    expect((await dailyPOST(new Request("http://x/api/cron/daily", { method: "POST", headers: { authorization: "Bearer s" } }))).status).toBe(200);
    process.env.CRON_SECRET = prev;
    expect(purgeSms).toHaveBeenCalledWith(now);
  });
});
