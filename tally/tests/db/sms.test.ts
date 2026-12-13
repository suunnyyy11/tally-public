import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { createHash, randomBytes } from "node:crypto";
import { env } from "./env";
import { loadFixtures } from "../fixtures/emails";
import { SMS_FIXTURES } from "../fixtures/sms";
import { fixtureExtractor, type Extraction, type Extractor } from "../../src/lib/ingest/extract";
import type { GmailSource } from "../../src/lib/ingest/gmail";
import { syncUser } from "../../src/lib/ingest/sync";
import { setSmsDepsForTest } from "../../src/lib/ingest/runtime";
import { drainAllPending, drainPending } from "../../src/lib/ingest/pending";
import { createSmsToken, revokeSmsToken, smsMessageId } from "../../src/lib/ingest/sms";
import { claimIngestLock, claimSyncLock, releaseIngestLock, releaseSyncLock, saveGmailConnection } from "../../src/lib/data/gmail";
import { listTransactions } from "../../src/lib/data/transactions";
import { POST } from "../../src/app/api/ingest/sms/route";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const NOW = new Date("2026-10-12T16:00:00.000Z"); // 21:30 IST on 12 Oct 2026
const created: string[] = [];
let n = 0;

beforeAll(() => {
  process.env.TALLY_TOKEN_KEY = process.env.TALLY_TOKEN_KEY || randomBytes(32).toString("base64");
});

afterEach(async () => {
  setSmsDepsForTest(null);
  for (const id of created.splice(0)) await admin.auth.admin.deleteUser(id);
});

async function newUser(): Promise<string> {
  const u = await admin.auth.admin.createUser({ email: `sms-${run}-${n++}@tally.test`, password: `pw-${run}-Test!`, email_confirm: true });
  if (u.error) throw u.error;
  created.push(u.data.user.id);
  return u.data.user.id;
}

const ex = (over: Partial<Extraction>): Extraction => ({
  is_money_event: true, kind: "debit", amount_rupees: 486, date: "2026-10-12", merchant: "Swiggy", category: "Food delivery",
  payment_method: "UPI", last4: null, order_ref: null, to_person: false, recurring: false, cycle: "none",
  next_renewal: null, trial_ends: null, confidence: "high", ...over,
});

function useSms(byText: Map<string, Extraction>, calls: { n: number } = { n: 0 }) {
  const extractor: Extractor = {
    async extract(email) {
      calls.n++;
      return byText.get(email.text) ?? null;
    },
  };
  setSmsDepsForTest({ admin: () => admin, extractor: () => extractor, now: () => NOW, sleep: async () => {} });
  return calls;
}

function post(token: string | null, body: unknown, raw = false) {
  return POST(
    new Request("http://x/api/ingest/sms", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: raw ? (body as string) : JSON.stringify(body),
    }),
  );
}

async function txs(userId: string) {
  const { data, error } = await admin.from("transactions").select("*").eq("user_id", userId).order("created_at");
  if (error) throw error;
  return data!;
}
async function linkedSenders(txId: string): Promise<string[]> {
  const { data, error } = await admin.from("transaction_emails").select("processed_emails(sender)").eq("transaction_id", txId);
  if (error) throw error;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((r: any) => (Array.isArray(r.processed_emails) ? r.processed_emails[0] : r.processed_emails).sender).sort();
}

const SWIGGY_SMS = SMS_FIXTURES[0].text; // HDFC "Sent Rs.250.00 ... To SWIGGY ... Ref 634512345678"
const swiggyEx = ex({ amount_rupees: 250, merchant: "Swiggy", order_ref: null });

describe("sms token", () => {
  it("is stored only as a SHA-256 hash, replaced on re-create, removed on turn off", async () => {
    const u = await newUser();
    const token = await createSmsToken(admin, u);
    expect(token.length).toBeGreaterThanOrEqual(43);
    const { data } = await admin.from("sms_tokens").select("*").eq("user_id", u).single();
    expect(data!.token_hash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(data)).not.toContain(token);
    const second = await createSmsToken(admin, u);
    expect(second).not.toBe(token);
    useSms(new Map());
    expect((await post(token, { text: "x" })).status).toBe(401);
    await revokeSmsToken(admin, u);
    expect((await post(second, { text: "x" })).status).toBe(401);
  });

  it("is invisible to signed-in users", async () => {
    const u = await newUser();
    await createSmsToken(admin, u);
    const email = `sms-rls-${run}@tally.test`;
    const made = await admin.auth.admin.createUser({ email, password: `pw-${run}-Test!`, email_confirm: true });
    created.push(made.data.user!.id);
    const c = createClient(env.url, env.anon, { auth: { persistSession: false } });
    await c.auth.signInWithPassword({ email, password: `pw-${run}-Test!` });
    const r = await c.from("sms_tokens").select("*");
    expect(r.data ?? []).toEqual([]);
    const l = await c.from("ingest_locks").select("*");
    expect(l.data ?? []).toEqual([]);
  });
});

describe("POST /api/ingest/sms", () => {
  it("401 without or with an unknown token", async () => {
    useSms(new Map());
    expect((await post(null, { text: SWIGGY_SMS })).status).toBe(401);
    expect((await post("nope", { text: SWIGGY_SMS })).status).toBe(401);
  });

  it("413 over 1000 chars, 400 for a bad body", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    useSms(new Map());
    expect((await post(t, { text: "UPI debited " + "x".repeat(1000) })).status).toBe(413);
    expect((await post(t, "not json", true)).status).toBe(400);
    expect((await post(t, { text: 5 })).status).toBe(400);
    // over 4 KB is refused before parsing, even when "text" itself is short
    expect((await post(t, { text: "UPI debited", pad: "x".repeat(5000) })).status).toBe(413);
  });

  it("200 logged:false for a non-UPI-debit and never calls the extractor", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    const calls = useSms(new Map());
    const res = await post(t, { text: SMS_FIXTURES[6].text });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ logged: false, reason: "not_upi_debit" });
    expect(calls.n).toBe(0);
    expect(await txs(u)).toHaveLength(0);
  });

  it("logs a UPI debit as one transaction with an SMS row (hash id, 60-char subject)", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    useSms(new Map([[SWIGGY_SMS, swiggyEx]]));
    const res = await post(t, { text: SWIGGY_SMS, receivedAt: "2026-10-12T15:00:00Z" });
    expect(res.status).toBe(200);
    expect((await res.json()).logged).toBe(true);
    const rows = await txs(u);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount_paise: 25000, counted_paise: 25000, occurred_on: "2026-10-12", merchant: "Swiggy", order_ref: null, upi_ref: "634512345678" });
    const { data } = await admin.from("processed_emails").select("*").eq("user_id", u);
    expect(data).toHaveLength(1);
    expect(data![0].sender).toBe("SMS");
    expect(data![0].gmail_id).toMatch(/^sms:[0-9a-f]{64}$/);
    expect(data![0].subject).toBe(SWIGGY_SMS.slice(0, 60));
    expect(data![0].status).toBe("transaction");
  });

  it("the same SMS forwarded twice is one transaction", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    const calls = useSms(new Map([[SWIGGY_SMS, swiggyEx]]));
    await post(t, { text: SWIGGY_SMS, receivedAt: "2026-10-12T15:00:00Z" });
    const again = await post(t, { text: SWIGGY_SMS, receivedAt: "2026-10-12T15:00:00Z" });
    expect(await again.json()).toEqual({ logged: false, reason: "duplicate" });
    expect(await txs(u)).toHaveLength(1);
    expect(calls.n).toBe(1);
  });

  it("two genuine Rs 50 UPI debits the same day with different refs are two transactions", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    const a = "Sent Rs.50.00 From HDFC Bank A/C x1234 To CHAIWALA On 12/10/26 Ref 634500000011 UPI";
    const b = "Sent Rs.50.00 From HDFC Bank A/C x1234 To CHAIWALA On 12/10/26 Ref 634500000022 UPI";
    useSms(new Map([[a, ex({ amount_rupees: 50, merchant: "Chaiwala" })], [b, ex({ amount_rupees: 50, merchant: "Chaiwala" })]]));
    await post(t, { text: a, receivedAt: "2026-10-12T05:00:00Z" });
    await post(t, { text: b, receivedAt: "2026-10-12T10:00:00Z" });
    const rows = await txs(u);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.counted_paise === 5000 && r.needs_check === false && r.order_ref === null)).toBe(true);
    expect(rows.map((r) => r.upi_ref).sort()).toEqual(["634500000011", "634500000022"]);
  });

  it("two Rs 50 SMS with no usable ref still never merge into one (same-sender guard), flagged to check", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    const a = "UPI: Rs 50 debited from A/c XX1234 to CHAIWALA at 8am";
    const b = "UPI: Rs 50 debited from A/c XX1234 to CHAIWALA at 6pm";
    useSms(new Map([[a, ex({ amount_rupees: 50, merchant: "Chaiwala" })], [b, ex({ amount_rupees: 50, merchant: "Chaiwala" })]]));
    await post(t, { text: a, receivedAt: "2026-10-12T05:00:00Z" });
    await post(t, { text: b, receivedAt: "2026-10-12T10:00:00Z" });
    const rows = await txs(u);
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.needs_check)).toHaveLength(1);
    // The flag says why, and the unflagged row carries no reason.
    expect(rows.find((r) => r.needs_check)!.check_reason).toBe("Same shop and amount within 2 days: a repeat purchase, or the same one twice?");
    expect(rows.find((r) => !r.needs_check)!.check_reason).toBeNull();
  });

  it("61st SMS in an hour is 429", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    useSms(new Map([[SWIGGY_SMS, swiggyEx]]));
    const rows = Array.from({ length: 60 }, (_, i) => ({
      user_id: u, gmail_id: `sms:filler-${i}`, sender: "SMS", subject: "x", status: "skipped",
      created_at: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
    }));
    expect((await admin.from("processed_emails").insert(rows)).error).toBeNull();
    const res = await post(t, { text: SWIGGY_SMS, receivedAt: "2026-10-12T15:00:00Z" });
    expect(res.status).toBe(429);
    expect(await txs(u)).toHaveLength(0);
    // older than an hour does not count
    await admin.from("processed_emails").update({ created_at: new Date(NOW.getTime() - 2 * 3600_000).toISOString() }).eq("user_id", u);
    expect((await post(t, { text: SWIGGY_SMS, receivedAt: "2026-10-12T15:00:00Z" })).status).toBe(200);
  });

  it("a refusal is recorded as failed", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    useSms(new Map()); // extractor returns null
    const res = await post(t, { text: SWIGGY_SMS, receivedAt: "2026-10-12T15:00:00Z" });
    expect(await res.json()).toEqual({ logged: false, reason: "unreadable" });
    expect(await txs(u)).toHaveLength(0);
  });
});

describe("SMS and the bank email for the same payment", () => {
  const hdfc = loadFixtures().find((f) => f.raw.gmailId === "fx-0001")!;
  const mailbox = (): GmailSource => ({
    async listIds() { return [hdfc.raw.gmailId]; },
    async get() { return hdfc.raw; },
  });
  const sms = "Rs 486.00 debited from A/c XX1234 on 12-10-26 to SWIGGY via UPI. UPI Ref 634599990001";

  async function sync(u: string) {
    return syncUser({ admin, userId: u, gmail: mailbox(), extractor: fixtureExtractor({ "fx-0001": hdfc.expected }), today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z" });
  }

  it("SMS first, email later: one transaction, two sources", async () => {
    const u = await newUser();
    await saveGmailConnection(admin, u, "1//r", "u@gmail.com");
    const t = await createSmsToken(admin, u);
    useSms(new Map([[sms, ex({ amount_rupees: 486, merchant: "Swiggy" })]]));
    expect((await post(t, { text: sms, receivedAt: "2026-10-12T15:00:00Z" })).status).toBe(200);
    expect((await sync(u)).linked).toBe(1);
    const rows = await txs(u);
    expect(rows).toHaveLength(1);
    expect(await linkedSenders(rows[0].id)).toEqual(["HDFC Bank InstaAlerts <alerts@hdfcbank.net>", "SMS"]);
  });

  it("email first, SMS later: one transaction, two sources", async () => {
    const u = await newUser();
    await saveGmailConnection(admin, u, "1//r", "u@gmail.com");
    const t = await createSmsToken(admin, u);
    await sync(u);
    useSms(new Map([[sms, ex({ amount_rupees: 486, merchant: "Swiggy" })]]));
    const res = await post(t, { text: sms, receivedAt: "2026-10-12T15:00:00Z" });
    expect(await res.json()).toMatchObject({ logged: true, linked: 1, added: 0 });
    const rows = await txs(u);
    expect(rows).toHaveLength(1);
    expect(await linkedSenders(rows[0].id)).toEqual(["HDFC Bank InstaAlerts <alerts@hdfcbank.net>", "SMS"]);
  });
});

describe("shared ingest lock", () => {
  it("SMS is queued (202, nothing written yet) while a Gmail sync holds the lock, and frees after", async () => {
    const u = await newUser();
    await saveGmailConnection(admin, u, "1//r", "u@gmail.com");
    const t = await createSmsToken(admin, u);
    useSms(new Map([[SWIGGY_SMS, swiggyEx]]));
    const claim = await claimSyncLock(admin, u);
    expect(claim.state).toBe("claimed");
    const res = await post(t, { text: SWIGGY_SMS, receivedAt: "2026-10-12T15:00:00Z" });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ queued: true });
    expect(await txs(u)).toHaveLength(0);
    await releaseSyncLock(admin, u, (claim as { at: string }).at);
    expect((await post(t, { text: SWIGGY_SMS, receivedAt: "2026-10-12T15:00:00Z" })).status).toBe(200);
    expect((await admin.from("ingest_locks").select("*").eq("user_id", u)).data).toHaveLength(0);
  });

  it("a Gmail sync is busy while an SMS holds the lock, and the column lock is not left behind", async () => {
    const u = await newUser();
    await saveGmailConnection(admin, u, "1//r", "u@gmail.com");
    const held = await claimIngestLock(admin, u);
    expect(held.state).toBe("claimed");
    expect((await claimSyncLock(admin, u)).state).toBe("busy");
    const { data } = await admin.from("gmail_connections").select("sync_started_at").eq("user_id", u).single();
    expect(data!.sync_started_at).toBeNull();
    await releaseIngestLock(admin, u, (held as { at: string }).at);
    expect((await claimSyncLock(admin, u)).state).toBe("claimed");
  });

  it("a user with no Gmail connection can still take and release the ingest lock; stale takeover works", async () => {
    const u = await newUser();
    expect((await claimSyncLock(admin, u)).state).toBe("none");
    const old = await claimIngestLock(admin, u, new Date(Date.now() - 11 * 60_000));
    const fresh = await claimIngestLock(admin, u);
    expect(old.state).toBe("claimed");
    expect(fresh.state).toBe("claimed");
    expect((await claimIngestLock(admin, u)).state).toBe("busy");
    await releaseIngestLock(admin, u, (old as { at: string }).at); // no-op: B holds it
    expect((await claimIngestLock(admin, u)).state).toBe("busy");
  });
});

describe("list rows know their source", () => {
  it("SMS-only rows are via sms; rows that also have an email are via email", async () => {
    const email = `sms-list-${run}@tally.test`;
    const pw = `pw-${run}-Test!`;
    const made = await admin.auth.admin.createUser({ email, password: pw, email_confirm: true });
    const u = made.data.user!.id;
    created.push(u);
    const c = createClient(env.url, env.anon, { auth: { persistSession: false } });
    await c.auth.signInWithPassword({ email, password: pw });
    const t = await createSmsToken(admin, u);
    useSms(new Map([[SWIGGY_SMS, swiggyEx]]));
    await post(t, { text: SWIGGY_SMS, receivedAt: "2026-10-12T15:00:00Z" });
    let list = await listTransactions(c, "2026-10-01", "2026-10-31");
    expect(list.map((r) => r.via)).toEqual(["sms"]);
    // a bank email for the same payment is linked: now it has an email source too
    const hdfc = loadFixtures().find((f) => f.raw.gmailId === "fx-0001")!;
    await saveGmailConnection(admin, u, "1//r", "u@gmail.com");
    const ex250 = { ...hdfc.expected, amount_rupees: 250 };
    await syncUser({
      admin, userId: u,
      gmail: { async listIds() { return ["fx-0001"]; }, async get() { return hdfc.raw; } },
      extractor: fixtureExtractor({ "fx-0001": ex250 }), today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z",
    });
    list = await listTransactions(c, "2026-10-01", "2026-10-31");
    expect(list).toHaveLength(1);
    expect(list[0].via).toBe("email");
    await admin.from("transactions").update({ source: "quick" }).eq("user_id", u);
    expect((await listTransactions(c, "2026-10-01", "2026-10-31"))[0].via).toBeNull();
  });
});

describe("UPI ref and merchant receipts", () => {
  const receipt = loadFixtures().find((f) => f.raw.gmailId === "fx-0002")!;
  const mailbox = (): GmailSource => ({
    async listIds() { return [receipt.raw.gmailId]; },
    async get() { return receipt.raw; },
  });
  const sms = "Rs 486.00 debited from A/c XX1234 on 12-10-26 to SWIGGY via UPI. UPI Ref 634599990002";
  const sync = (u: string) =>
    syncUser({ admin, userId: u, gmail: mailbox(), extractor: fixtureExtractor({ "fx-0002": receipt.expected }), today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z" });

  it("SMS (with ref) then the Swiggy receipt is one transaction", async () => {
    const u = await newUser();
    await saveGmailConnection(admin, u, "1//r", "u@gmail.com");
    const t = await createSmsToken(admin, u);
    // even if the extractor puts the ref in order_ref, SMS rows never carry an order_ref
    useSms(new Map([[sms, ex({ amount_rupees: 486, merchant: "Swiggy", order_ref: "634599990002" })]]));
    await post(t, { text: sms, receivedAt: "2026-10-12T15:00:00Z" });
    expect((await sync(u)).linked).toBe(1);
    const rows = await txs(u);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ order_ref: "SW-84213907", upi_ref: "634599990002" });
  });

  it("the receipt first, then the SMS: one transaction, receipt's order_ref kept", async () => {
    const u = await newUser();
    await saveGmailConnection(admin, u, "1//r", "u@gmail.com");
    const t = await createSmsToken(admin, u);
    await sync(u);
    useSms(new Map([[sms, ex({ amount_rupees: 486, merchant: "Swiggy" })]]));
    const res = await post(t, { text: sms, receivedAt: "2026-10-12T15:00:00Z" });
    expect(await res.json()).toMatchObject({ logged: true, linked: 1, added: 0 });
    const rows = await txs(u);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ order_ref: "SW-84213907", upi_ref: "634599990002" });
  });

  it("a text re-forwarded after midnight (different date, same ref) adds nothing", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    useSms(new Map([[sms, ex({ amount_rupees: 486, merchant: "Swiggy" })]]));
    await post(t, { text: sms, receivedAt: "2026-10-12T15:00:00Z" });
    const again = await post(t, { text: sms, receivedAt: "2026-10-12T19:00:00Z" }); // 00:30 IST next day
    expect(await again.json()).toEqual({ logged: false, reason: "duplicate" });
    expect(await txs(u)).toHaveLength(1);
  });

  it("a bare 12-digit number is not taken as the ref", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    const text = "UPI debit Rs 486.00 to SWIGGY. Call 123456789012 if not you. Debited.";
    useSms(new Map([[text, ex({ amount_rupees: 486, merchant: "Swiggy" })]]));
    await post(t, { text, receivedAt: "2026-10-12T15:00:00Z" });
    expect((await txs(u))[0].upi_ref).toBeNull();
  });
});

describe("pending queue", () => {
  const A = "Rs 111.00 debited from A/c XX1234 to ALPHA via UPI. UPI Ref 634500010001";
  const B = "Rs 222.00 debited from A/c XX1234 to BETA via UPI. UPI Ref 634500010002";
  const exA = ex({ amount_rupees: 111, merchant: "Alpha" });
  const exB = ex({ amount_rupees: 222, merchant: "Beta" });
  const pending = async (u: string) => (await admin.from("sms_pending").select("*").eq("user_id", u).order("created_at")).data!;

  it("an SMS during a held lock is 202 queued, then the next SMS (handled first) drains it", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    useSms(new Map([[A, exA], [B, exB]]));
    const held = await claimIngestLock(admin, u);
    const res = await post(t, { text: A, receivedAt: "2026-10-12T15:00:00Z" });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ queued: true });
    expect(await pending(u)).toHaveLength(1);
    // forwarding it again while busy does not duplicate the pending row
    await post(t, { text: A, receivedAt: "2026-10-12T15:00:00Z" });
    expect(await pending(u)).toHaveLength(1);
    await releaseIngestLock(admin, u, (held as { at: string }).at);
    expect((await post(t, { text: B, receivedAt: "2026-10-12T15:05:00Z" })).status).toBe(200);
    const rows = await txs(u);
    expect(rows.map((r) => r.amount_paise).sort()).toEqual([11100, 22200]);
    expect(await pending(u)).toHaveLength(0);
  });

  it("an extractor throw is queued, then drained by a later Gmail sync", async () => {
    const u = await newUser();
    await saveGmailConnection(admin, u, "1//r", "u@gmail.com");
    const t = await createSmsToken(admin, u);
    setSmsDepsForTest({ admin: () => admin, extractor: () => ({ async extract() { throw new Error("down"); } }), now: () => NOW, sleep: async () => {} });
    const res = await post(t, { text: A, receivedAt: "2026-10-12T15:00:00Z" });
    expect(res.status).toBe(202);
    expect(await txs(u)).toHaveLength(0);
    expect(await pending(u)).toHaveLength(1);
    const extractor: Extractor = { async extract(e) { return e.text === A ? exA : null; } };
    await syncUser({ admin, userId: u, gmail: { async listIds() { return []; }, async get() { throw new Error("none"); } }, extractor, today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z" });
    expect(await txs(u)).toHaveLength(1);
    expect(await pending(u)).toHaveLength(0);
  });

  it("a pending row stays when its extraction fails again", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    setSmsDepsForTest({ admin: () => admin, extractor: () => ({ async extract() { throw new Error("down"); } }), now: () => NOW, sleep: async () => {} });
    await post(t, { text: A, receivedAt: "2026-10-12T15:00:00Z" });
    await post(t, { text: B, receivedAt: "2026-10-12T15:05:00Z" });
    expect((await pending(u)).map((p) => p.text)).toEqual([A, B]);
  });

  it("pending rows count toward the 60 per hour limit", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    useSms(new Map([[B, exB]]));
    const rows = Array.from({ length: 60 }, (_, i) => ({ user_id: u, msg_id: `sms:p${i}`, text: `UPI debited ${i}`, received_on: "2026-10-12" }));
    expect((await admin.from("sms_pending").insert(rows)).error).toBeNull();
    expect((await post(t, { text: B, receivedAt: "2026-10-12T15:00:00Z" })).status).toBe(429);
  });

  it("a drain handles at most 20 rows, oldest first", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    const seen: string[] = [];
    const extractor: Extractor = {
      async extract(e) {
        seen.push(e.text);
        return ex({ amount_rupees: 10, merchant: `M${seen.length}` });
      },
    };
    setSmsDepsForTest({ admin: () => admin, extractor: () => extractor, now: () => NOW, sleep: async () => {} });
    const rows = Array.from({ length: 25 }, (_, i) => {
      const text = `UPI debited Rs 10 to M${i} UPI Ref 6345000200${String(i).padStart(2, "0")}`;
      return { user_id: u, msg_id: smsMessageId(text, "2026-10-12"), text, received_on: "2026-10-12", created_at: new Date(NOW.getTime() - (100 - i) * 1000).toISOString() };
    });
    expect((await admin.from("sms_pending").insert(rows)).error).toBeNull();
    await post(t, { text: B, receivedAt: "2026-10-12T15:00:00Z" });
    // The incoming SMS is handled first, then the 20 oldest queued rows.
    expect(seen[0]).toBe(B);
    expect(seen.slice(1, 21)).toEqual(rows.slice(0, 20).map((r) => r.text));
    expect(await pending(u)).toHaveLength(5);
  });

  it("60 old pending rows (2 hours ago) do not block a new SMS", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    useSms(new Map([[B, exB]]));
    const old = new Date(NOW.getTime() - 2 * 3600_000).toISOString();
    const rows = Array.from({ length: 60 }, (_, i) => ({ user_id: u, msg_id: `sms:old${i}`, text: `UPI debited ${i}`, received_on: "2026-10-12", created_at: old }));
    expect((await admin.from("sms_pending").insert(rows)).error).toBeNull();
    expect((await post(t, { text: B, receivedAt: "2026-10-12T15:00:00Z" })).status).toBe(200);
  });

  it("drainAllPending drains an SMS-only user and skips a user whose lock is held", async () => {
    const a = await newUser();
    const b = await newUser();
    const extractor: Extractor = { async extract(e) { return e.text === A ? exA : e.text === B ? exB : null; } };
    const row = (u: string, text: string) => ({ user_id: u, msg_id: smsMessageId(text, "2026-10-12"), text, received_on: "2026-10-12" });
    await admin.from("sms_pending").insert([row(a, A), row(b, B)]);
    const held = await claimIngestLock(admin, b);
    const r = await drainAllPending(admin, { extractor, now: () => NOW }, { budgetMs: 60_000 });
    expect(r.processed).toBe(1);
    expect(await txs(a)).toHaveLength(1);
    expect(await pending(a)).toHaveLength(0);
    expect(await txs(b)).toHaveLength(0);
    expect(await pending(b)).toHaveLength(1);
    await releaseIngestLock(admin, b, (held as { at: string }).at);
    expect((await admin.from("ingest_locks").select("*").eq("user_id", a)).data).toHaveLength(0);
  });

  it("the drain budget stops it early (fake clock), and syncUser honours drainBudgetMs", async () => {
    const u = await newUser();
    let t = 0;
    const extractor: Extractor = { async extract() { t += 10_000; return ex({ amount_rupees: 10, merchant: "M" }); } };
    const rows = Array.from({ length: 5 }, (_, i) => {
      const text = `UPI debited Rs 10 to M${i} UPI Ref 6345000300${String(i).padStart(2, "0")}`;
      return { user_id: u, msg_id: smsMessageId(text, "2026-10-12"), text, received_on: "2026-10-12", created_at: new Date(NOW.getTime() - (50 - i) * 1000).toISOString() };
    });
    await admin.from("sms_pending").insert(rows);
    const done = await drainPending({ admin, extractor, now: () => NOW }, u, { budgetMs: 25_000, clock: () => t });
    expect(done).toBe(3);
    expect(await pending(u)).toHaveLength(2);
    await saveGmailConnection(admin, u, "1//r", "u@gmail.com");
    await syncUser({ admin, userId: u, gmail: { async listIds() { return []; }, async get() { throw new Error("none"); } }, extractor, today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z", drainBudgetMs: 0 });
    expect(await pending(u)).toHaveLength(2);
  });

  it("an unexpected DB error queues the SMS (202); if queueing fails too it is 500", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    const failing = (tables: string[]) =>
      new Proxy(admin, { get: (target, prop) => (prop === "from" ? (tbl: string) => { if (tables.includes(tbl)) throw new Error("db down"); return target.from(tbl); } : Reflect.get(target, prop)) });
    const extractor: Extractor = { async extract() { return exA; } };
    setSmsDepsForTest({ admin: () => failing(["categories"]), extractor: () => extractor, now: () => NOW, sleep: async () => {} });
    const res = await post(t, { text: A, receivedAt: "2026-10-12T15:00:00Z" });
    expect(res.status).toBe(202);
    expect(await pending(u)).toHaveLength(1);
    await admin.from("sms_pending").delete().eq("user_id", u);
    setSmsDepsForTest({ admin: () => failing(["categories", "sms_pending"]), extractor: () => extractor, now: () => NOW, sleep: async () => {} });
    expect((await post(t, { text: B, receivedAt: "2026-10-12T15:00:00Z" })).status).toBe(500);
  });

  it("a queued duplicate of an already processed SMS is deleted without reprocessing", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    const calls = useSms(new Map([[A, exA]]));
    await post(t, { text: A, receivedAt: "2026-10-12T15:00:00Z" });
    expect(calls.n).toBe(1);
    await admin.from("sms_pending").insert({ user_id: u, msg_id: smsMessageId(A, "2026-10-12"), text: A, received_on: "2026-10-12" });
    const extractor: Extractor = { async extract() { calls.n++; return exA; } };
    await drainAllPending(admin, { extractor, now: () => NOW }, { budgetMs: 60_000 });
    expect(calls.n).toBe(1);
    expect(await pending(u)).toHaveLength(0);
    expect(await txs(u)).toHaveLength(1);
  });
});
