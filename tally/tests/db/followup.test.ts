import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { env } from "./env";
import type { Extraction, Extractor } from "../../src/lib/ingest/extract";
import type { GmailSource } from "../../src/lib/ingest/gmail";
import type { RawEmail } from "../../src/lib/ingest/types";
import { syncUser } from "../../src/lib/ingest/sync";
import { drainPending } from "../../src/lib/ingest/pending";
import { ingestSms } from "../../src/lib/ingest/sms";
import { CRON_MIN_USER_MS } from "../../src/lib/ingest/runtime";
import { saveGmailConnection } from "../../src/lib/data/gmail";
import { parseSearch, searchTransactions } from "../../src/lib/data/search";
import { spentInMonth } from "../../src/lib/money/totals";
import type { Tx } from "../../src/lib/money/types";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const created: string[] = [];
let n = 0;

beforeAll(() => {
  process.env.TALLY_TOKEN_KEY = process.env.TALLY_TOKEN_KEY || randomBytes(32).toString("base64");
});
afterEach(async () => {
  for (const id of created.splice(0)) await admin.auth.admin.deleteUser(id);
});

async function newUser(connect = false): Promise<string> {
  const u = await admin.auth.admin.createUser({ email: `fu-${run}-${n++}@tally.test`, password, email_confirm: true });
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
async function lastSynced(userId: string) {
  const { data } = await admin.from("gmail_connections").select("last_synced_at").eq("user_id", userId).single();
  return data!.last_synced_at as string | null;
}
const ex = (over: Partial<Extraction>): Extraction => ({
  is_money_event: true, kind: "debit", amount_rupees: 486, date: "2026-10-12", merchant: "Swiggy", category: "Food delivery",
  payment_method: null, last4: null, order_ref: null, to_person: false, recurring: false, cycle: "none",
  next_renewal: null, trial_ends: null, confidence: "high", ...over,
});
const email = (id: string, from: string, date: string, text: string, extra: Partial<RawEmail> = {}): RawEmail =>
  ({ gmailId: id, from, subject: "Alert", date, text, html: null, ...extra });
function mailbox(emails: RawEmail[]): GmailSource {
  return {
    async listIds() {
      return [...emails].sort((a, b) => (b.internalDate ?? b.date).localeCompare(a.internalDate ?? a.date) || b.gmailId.localeCompare(a.gmailId)).map((e) => e.gmailId);
    },
    async get(id) {
      return emails.find((e) => e.gmailId === id)!;
    },
  };
}
const byId = (m: Record<string, Extraction>): Extractor => ({ async extract(e) { return m[e.gmailId] ?? null; } });
const syncAt = (u: string, emails: RawEmail[], m: Record<string, Extraction>, nowIso: string, extra: Record<string, unknown> = {}) =>
  syncUser({ admin, userId: u, gmail: mailbox(emails), extractor: byId(m), today: nowIso.slice(0, 10), nowIso, ...extra });
const toTxs = (rows: Awaited<ReturnType<typeof txs>>): Tx[] =>
  rows.map((r) => ({ id: r.id, date: r.occurred_on, amountPaise: Number(r.amount_paise), countedPaise: Number(r.counted_paise), kind: r.kind, status: r.status, merchant: r.merchant, categoryId: r.category_id, source: r.source, needsCheck: r.needs_check, note: r.note }));

const BANK = "HDFC Bank InstaAlerts <alerts@hdfcbank.net>";
const SWIGGY = "Swiggy <noreply@swiggy.in>";

describe("O1: cancel + refund, then a re-order of the same item", () => {
  it("receipt + alert for the re-order make one new counted spend; the refunded original stays refunded", async () => {
    const u = await newUser(true);
    const first = [
      email("o1r", SWIGGY, "2026-12-01", "Order SW-1 Rs 486"),
      email("o1b", BANK, "2026-12-01", "Rs 486.00 debited from A/c XX1234 to SWIGGY."),
      email("o1x", SWIGGY, "2026-12-02", "Refund for order SW-1 Rs 486"),
    ];
    await syncAt(u, first, {
      o1r: ex({ kind: "receipt", order_ref: "SW-1", date: "2026-12-01" }),
      o1b: ex({ date: "2026-12-01" }),
      o1x: ex({ kind: "refund", order_ref: "SW-1", date: "2026-12-02" }),
    }, "2026-12-02T10:00:00.000Z");
    const second = [
      email("o2r", SWIGGY, "2026-12-03", "Order SW-2 Rs 486"),
      email("o2b", BANK, "2026-12-03", "Rs 486.00 debited from A/c XX1234 to SWIGGY."),
    ];
    await syncAt(u, second, { o2r: ex({ kind: "receipt", order_ref: "SW-2", date: "2026-12-03" }), o2b: ex({ date: "2026-12-03" }) }, "2026-12-03T10:00:00.000Z");
    const rows = await txs(u);
    const spends = rows.filter((r) => r.kind === "spend");
    expect(spends.map((s) => [s.order_ref, s.status])).toEqual([["SW-1", "refunded"], ["SW-2", "active"]]);
    expect(spentInMonth(toTxs(rows), { year: 2026, month: 12 })).toBe(48600);
  });
});

describe("N2: a merchant's 12-digit order number stays an order ref", () => {
  it("Swiggy 'payment successful' with a 12-digit order number, then the bank SMS -> one transaction", async () => {
    const u = await newUser(true);
    const r = email("sw", SWIGGY, "2026-10-12", "Payment successful for your order 123456789012. Rs 486 paid.");
    await syncAt(u, [r], { sw: ex({ order_ref: "123456789012" }) }, "2026-10-12T10:00:00.000Z");
    let rows = await txs(u);
    expect(rows[0]).toMatchObject({ order_ref: "123456789012", upi_ref: null });
    const sms = "Rs 486.00 debited from A/c XX1234 to SWIGGY via UPI. UPI Ref 634512345678";
    const res = await ingestSms({ admin, extractor: { async extract() { return ex({}); } }, now: () => new Date("2026-10-12T16:00:00Z"), sleep: async () => {} }, u, sms, "2026-10-12T15:00:00Z");
    expect(res).toMatchObject({ kind: "logged", linked: 1 });
    rows = await txs(u);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ order_ref: "123456789012", upi_ref: "634512345678" });
  });
});

describe("N4 / X1: the sync point never passes unread mail", () => {
  it("deadline hold uses min(header date, internalDate): a future-dated header cannot push it forward", async () => {
    const u = await newUser(true);
    const emails = [
      email("a", "s1@x.in", "2026-10-01", "Paid Rs 101", { internalDate: "2026-10-01" }),
      email("b", "s2@x.in", "2027-01-01", "Paid Rs 102", { internalDate: "2026-10-02" }), // header claims next year
      email("c", "s3@x.in", "2026-10-03", "Paid Rs 103", { internalDate: "2026-10-03" }),
    ];
    let t = 0;
    const m: Record<string, Extraction> = { a: ex({ amount_rupees: 101, merchant: "S1", date: null }), b: ex({ amount_rupees: 102, merchant: "S2", date: null }), c: ex({ amount_rupees: 103, merchant: "S3", date: null }) };
    const slow: Extractor = { async extract(e) { t += 10_000; return m[e.gmailId]; } };
    const r = await syncUser({ admin, userId: u, gmail: mailbox(emails), extractor: slow, today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z", deadlineMs: 15_000, clock: () => t });
    expect(r.processed).toBe(2);
    expect(await lastSynced(u)).toBe(new Date("2026-10-02T00:00:00+05:30").toISOString().replace(".000Z", "+00:00"));
  });

  it("when the list hits the id cap, the sync point holds at the oldest listed email's date, not now", async () => {
    const u = await newUser(true);
    const emails = ["2026-10-05", "2026-10-06", "2026-10-07"].map((d, i) => email(`k${i}`, `s${i}@x.in`, d, "x", { internalDate: d }));
    const none = ex({ is_money_event: false, kind: "none", amount_rupees: null });
    const r = await syncUser({ admin, userId: u, gmail: mailbox(emails), extractor: { async extract() { return none; } }, today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z", listCap: 3 });
    expect(r.processed).toBe(3);
    expect(await lastSynced(u)).toBe(new Date("2026-10-05T00:00:00+05:30").toISOString().replace(".000Z", "+00:00"));
  });
});

describe("N5: SMS forwarded again around IST midnight", () => {
  const text = "Rs 75.00 debited from A/c XX1234 to CHAIPOINT via UPI.";
  const deps = (calls: { n: number }) => ({
    admin, now: () => new Date("2026-10-12T19:00:00Z"), sleep: async () => {},
    extractor: { async extract() { calls.n++; return ex({ amount_rupees: 75, merchant: "Chaipoint" }); } } as Extractor,
  });
  it("23:30 then 00:10 is one payment", async () => {
    const u = await newUser();
    const calls = { n: 0 };
    expect((await ingestSms(deps(calls), u, text, "2026-10-12T18:00:00Z")).kind).toBe("logged");
    expect(await ingestSms(deps(calls), u, text, "2026-10-12T18:40:00Z")).toEqual({ kind: "ignored", reason: "duplicate" });
    expect(await txs(u)).toHaveLength(1);
  });
  it("reversed order (00:10 first, then the 23:30 copy) is one payment", async () => {
    const u = await newUser();
    const calls = { n: 0 };
    expect((await ingestSms(deps(calls), u, text, "2026-10-12T18:40:00Z")).kind).toBe("logged");
    expect(await ingestSms(deps(calls), u, text, "2026-10-12T18:00:00Z")).toEqual({ kind: "ignored", reason: "duplicate" });
    expect(await txs(u)).toHaveLength(1);
  });
  it("identical text 24 hours apart is two payments", async () => {
    const u = await newUser();
    const calls = { n: 0 };
    expect((await ingestSms(deps(calls), u, text, "2026-10-11T12:00:00Z")).kind).toBe("logged");
    // the first copy was processed a day ago
    await admin.from("processed_emails").update({ created_at: new Date(Date.now() - 24 * 3600_000).toISOString() }).eq("user_id", u);
    expect((await ingestSms(deps(calls), u, text, "2026-10-12T12:00:00Z")).kind).toBe("logged");
    expect(await txs(u)).toHaveLength(2);
  });
});

describe("O3: a bare number searches amount and merchant", () => {
  it("'99' finds a Rs 99 spend and the '99 Store' merchant; '7-11' finds the 7-11 merchant and amounts 7-11", async () => {
    const u = await newUser();
    const other = (await admin.from("categories").select("id").eq("user_id", u).eq("name", "Other").single()).data!.id;
    const row = (merchant: string, paise: number, day: string) => ({
      user_id: u, occurred_on: day, amount_paise: paise, counted_paise: paise, kind: "spend", merchant, category_id: other, source: "quick",
    });
    expect((await admin.from("transactions").insert([
      row("Chai", 9900, "2026-12-01"), row("99 Store", 45000, "2026-12-03"), row("Cafe", 12000, "2026-12-02"),
      row("7-11", 30000, "2026-12-04"), row("Kiosk", 900, "2026-12-05"),
    ])).error).toBeNull();
    const sb = await signedIn(u);
    const names = async (q: string) => (await searchTransactions(sb, parseSearch({ q }, { today: "2026-12-10" }))).map((t) => t.merchant);
    expect(await names("99")).toEqual(["99 Store", "Chai"]);
    expect(await names("99 store")).toEqual(["99 Store", "Chai"]); // amount 99 OR merchant contains "99 store"
    expect(await names("7-11")).toEqual(["Kiosk", "7-11"]);
    expect(await names(">1000")).toEqual([]);
    expect(await names("99 dec")).toEqual(["99 Store", "Chai"]);
    expect(await names("99 nov")).toEqual([]);
  });
});

describe("N6: the cron keeps a worst-case email in reserve", () => {
  it("does not start a user with under 60 s left", () => {
    expect(CRON_MIN_USER_MS).toBe(60_000);
  });
});

describe("Round 3: an exact ref wins over an active candidate (DB)", () => {
  it("O1 (U1) refunded, O2 active; a late O1 bank email links to O1 and O2's alert to O2: one counted spend", async () => {
    const u = await newUser(true);
    const u1 = "634500000001";
    const u2 = "634500000002";
    const smsDeps = { admin, extractor: { async extract() { return ex({ date: "2026-12-01" }); } } as Extractor, now: () => new Date("2026-12-01T07:00:00Z"), sleep: async () => {} };
    expect((await ingestSms(smsDeps, u, `Rs 486.00 debited from A/c XX1234 to SWIGGY via UPI. UPI Ref ${u1}`, "2026-12-01T06:00:00Z")).kind).toBe("logged");
    await syncAt(u, [
      email("rf", SWIGGY, "2026-12-02", "Refund for order SW-1 Rs 486"),
      email("o2r", SWIGGY, "2026-12-03", "Order SW-2 Rs 486"),
    ], {
      rf: ex({ kind: "refund", order_ref: "SW-1", date: "2026-12-02" }),
      o2r: ex({ kind: "receipt", order_ref: "SW-2", date: "2026-12-03" }),
    }, "2026-12-03T10:00:00.000Z");
    await syncAt(u, [
      email("o1b", BANK, "2026-12-01", `Rs 486.00 debited from A/c XX1234 to SWIGGY. UPI Ref ${u1}`),
      email("o2b", BANK, "2026-12-03", `Rs 486.00 debited from A/c XX1234 to SWIGGY. UPI Ref ${u2}`),
    ], { o1b: ex({ date: "2026-12-01" }), o2b: ex({ date: "2026-12-03" }) }, "2026-12-04T10:00:00.000Z");
    const rows = await txs(u);
    const spends = rows.filter((r) => r.kind === "spend");
    expect(spends.map((s) => [s.upi_ref, s.order_ref, s.status])).toEqual([[u1, null, "refunded"], [u2, "SW-2", "active"]]);
    expect(spentInMonth(toTxs(rows), { year: 2026, month: 12 })).toBe(48600);
  });
});

describe("Round 3: the midnight window is measured between receipt times", () => {
  it("a backlog drain of yesterday's and today's identical ref-less texts, received 16 h apart, gives two payments", async () => {
    const u = await newUser();
    const text = "Rs 60.00 debited from A/c XX1234 to TEASTALL via UPI.";
    const down: Extractor = { async extract() { throw new Error("AI down"); } };
    const base = { admin, now: () => new Date("2026-10-12T05:00:00Z"), sleep: async () => {} };
    expect(await ingestSms({ ...base, extractor: down }, u, text, "2026-10-11T12:00:00Z")).toEqual({ kind: "queued" }); // 17:30 IST 11 Oct
    expect(await ingestSms({ ...base, extractor: down }, u, text, "2026-10-12T04:00:00Z")).toEqual({ kind: "queued" }); // 09:30 IST 12 Oct
    const up: Extractor = { async extract() { return ex({ amount_rupees: 60, merchant: "Teastall", date: null }); } };
    expect(await drainPending({ admin, extractor: up, now: base.now }, u)).toBe(2);
    expect(await txs(u)).toHaveLength(2);
  });
});
