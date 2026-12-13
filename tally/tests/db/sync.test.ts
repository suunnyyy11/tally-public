import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { env } from "./env";
import { loadFixtures } from "../fixtures/emails";
import { fixtureExtractor, type Extraction, type Extractor } from "../../src/lib/ingest/extract";
import { GmailAuthError, GmailTransientError, type GmailSource } from "../../src/lib/ingest/gmail";
import type { RawEmail } from "../../src/lib/ingest/types";
import { linkTransactionEmail, syncUser } from "../../src/lib/ingest/sync";
import { claimSyncLock, markSynced, releaseSyncLock, requestOlderMonth, saveGmailConnection } from "../../src/lib/data/gmail";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const TODAY = "2026-12-10";
const NOW = "2026-12-10T08:00:00.000Z";
const fixtures = loadFixtures();
const byId = Object.fromEntries(fixtures.map((f) => [f.raw.gmailId, f.expected]));
const created: string[] = [];
let n = 0;

beforeAll(() => {
  process.env.TALLY_TOKEN_KEY = process.env.TALLY_TOKEN_KEY || randomBytes(32).toString("base64");
});

afterEach(async () => {
  for (const id of created.splice(0)) await admin.auth.admin.deleteUser(id);
});

async function newUser(connect = true): Promise<string> {
  const u = await admin.auth.admin.createUser({ email: `sync-${run}-${n++}@tally.test`, password: `pw-${run}-Test!`, email_confirm: true });
  if (u.error) throw u.error;
  created.push(u.data.user.id);
  if (connect) await saveGmailConnection(admin, u.data.user.id, "1//r", "u@gmail.com");
  return u.data.user.id;
}

/** Fake mailbox. listIds returns newest first, like Gmail. */
function source(emails: RawEmail[], opts: { authErrorOnGet?: number } = {}) {
  const queries: string[] = [];
  const gets: string[] = [];
  const src: GmailSource = {
    async listIds(q) {
      queries.push(q);
      return [...emails].sort((a, b) => b.date.localeCompare(a.date) || b.gmailId.localeCompare(a.gmailId)).map((e) => e.gmailId);
    },
    async get(id) {
      gets.push(id);
      if (opts.authErrorOnGet && gets.length === opts.authErrorOnGet) throw new GmailAuthError();
      return emails.find((e) => e.gmailId === id)!;
    },
  };
  return { src, queries, gets };
}

const fixtureEmails = fixtures.map((f) => f.raw);
const deps = (userId: string, src: GmailSource, extractor: Extractor = fixtureExtractor(byId)) => ({
  admin, userId, gmail: src, extractor, today: TODAY, nowIso: NOW,
});

async function txs(userId: string) {
  const { data, error } = await admin.from("transactions").select("*").eq("user_id", userId).order("occurred_on");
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

async function readFrom(userId: string) {
  const { data } = await admin.from("gmail_connections").select("read_from, backfill_from").eq("user_id", userId).single();
  return data as { read_from: string | null; backfill_from: string | null };
}

describe("syncUser: how far back it reads", () => {
  it("a first sync starts on the 1st of last month and remembers it", async () => {
    const userId = await newUser();
    const { src, queries } = source([]);
    await syncUser(deps(userId, src));
    expect(queries[0]).toContain("after:2026/11/01 ");
    expect(await readFrom(userId)).toEqual({ read_from: "2026-11-01", backfill_from: null });
  });

  it("asking for one more month reads from there once, then goes back to reading new mail", async () => {
    const userId = await newUser();
    await syncUser(deps(userId, source([]).src));
    expect(await requestOlderMonth(admin, userId, TODAY)).toBe("2026-10-01");
    expect(await readFrom(userId)).toEqual({ read_from: "2026-10-01", backfill_from: "2026-10-01" });

    const a = source([]);
    await syncUser(deps(userId, a.src));
    expect(a.queries[0]).toContain("after:2026/10/01 ");
    expect(await readFrom(userId)).toEqual({ read_from: "2026-10-01", backfill_from: null });

    const b = source([]);
    await syncUser(deps(userId, b.src));
    expect(b.queries[0]).toContain("after:2026/12/08 "); // back to the sync point less the 2-day overlap
  });

  it("an older month asked for during a run is not lost when that run finishes", async () => {
    const userId = await newUser();
    await syncUser(deps(userId, source([]).src));
    await requestOlderMonth(admin, userId, TODAY); // October
    const src: GmailSource = {
      async listIds() {
        await requestOlderMonth(admin, userId, TODAY); // September, tapped while the October run is going
        return [];
      },
      async get() { throw new Error("none"); },
    };
    await syncUser(deps(userId, src));
    expect(await readFrom(userId)).toEqual({ read_from: "2026-09-01", backfill_from: "2026-09-01" });
  });

  it("stops at 12 months back", async () => {
    const userId = await newUser();
    await syncUser(deps(userId, source([]).src));
    await admin.from("gmail_connections").update({ read_from: "2025-12-01" }).eq("user_id", userId);
    expect(await requestOlderMonth(admin, userId, TODAY)).toBeNull();
    expect((await readFrom(userId)).read_from).toBe("2025-12-01");
  });
});

describe("syncUser: full fixture mailbox", () => {
  it("applies the planner's decisions and is idempotent", async () => {
    const userId = await newUser();
    const { src, queries } = source(fixtureEmails);
    const r = await syncUser(deps(userId, src));
    // A first sync starts on the 1st of last month.
    expect(queries[0]).toContain("after:2026/11/01");
    expect(r).toMatchObject({ status: "ok", processed: 19, added: 15, linked: 1 });
    expect(r.error).toBeUndefined();

    const rows = await txs(userId);
    expect(rows).toHaveLength(15);
    const by = (m: string, kind?: string) => rows.filter((t) => t.merchant === m && (!kind || t.kind === kind));

    // Swiggy alert + receipt = one transaction with two linked emails.
    const swiggy = by("Swiggy");
    expect(swiggy).toHaveLength(1);
    const links = await admin.from("transaction_emails").select("email_id").eq("transaction_id", swiggy[0].id);
    expect(links.data).toHaveLength(2);

    // Amazon fully refunded: original stays, refund row points at it.
    const amazon = by("Amazon", "spend")[0];
    expect(amazon.status).toBe("refunded");
    const amazonRefund = by("Amazon", "refund")[0];
    expect(amazonRefund.refund_of).toBe(amazon.id);
    expect(amazonRefund.counted_paise).toBe(0);
    expect(amazonRefund.user_id).toBe(userId);

    // Myntra partial refund: counted drops by 1099.
    const myntra = by("Myntra", "spend")[0];
    expect(Number(myntra.counted_paise)).toBe(329800 - 109900);
    expect(by("Myntra", "refund")[0].refund_of).toBe(myntra.id);

    // Paytm cashback tied by order ref; PhonePe cashback untied.
    const jio = by("Jio")[0];
    expect(Number(jio.counted_paise)).toBe(74900 - 2500);
    expect(by("Paytm", "cashback")[0].refund_of).toBe(jio.id);
    expect(by("PhonePe", "cashback")[0].refund_of).toBeNull();

    expect(rows.find((t) => t.kind === "transfer")).toBeTruthy();
    expect(rows.find((t) => t.kind === "income")).toBeTruthy();
    const cats = await admin.from("categories").select("id, name").eq("user_id", userId);
    const catName = (id: string) => cats.data!.find((c) => c.id === id)!.name;
    expect(catName(by("Netflix")[0].category_id)).toBe("Subscriptions");
    expect(catName(by("Rahul Sharma")[0].category_id)).toBe("People");
    for (const t of rows) expect(t.user_id).toBe(userId);

    const pe = await processed(userId);
    expect(pe).toHaveLength(19);
    const count = (s: string) => pe.filter((p) => p.status === s).length;
    expect(count("skipped")).toBe(2);
    expect(count("hint")).toBe(1);
    expect(count("transaction")).toBe(16);
    expect(pe.find((p) => p.gmail_id === "fx-0015")!.hint).toMatchObject({ merchant: "Spotify" });
    for (const p of pe) {
      expect(p.excerpt).toBeNull(); // no part of an email's text is kept
      expect(p.user_id).toBe(userId);
    }
    expect(await lastSynced(userId)).toBe("2026-12-10T08:00:00+00:00");

    // Second run: nothing new.
    const again = source(fixtureEmails);
    const r2 = await syncUser(deps(userId, again.src));
    expect(r2).toMatchObject({ status: "ok", processed: 0, added: 0, linked: 0, flagged: 0 });
    expect(again.gets).toHaveLength(0);
    expect(again.queries[0]).toContain("after:2026/12/08"); // last sync minus 2 days
    expect(await txs(userId)).toHaveLength(15);
    expect(await processed(userId)).toHaveLength(19);
  });

  it("expires cleanly on GmailAuthError, then catches up without duplicates", async () => {
    const userId = await newUser();
    await markSynced(admin, userId, "2026-12-01T00:00:00.000Z");
    const first = source(fixtureEmails, { authErrorOnGet: 3 });
    const r = await syncUser(deps(userId, first.src));
    expect(r).toMatchObject({ status: "expired", processed: 2 });
    expect(first.queries[0]).toContain("after:2026/11/29");
    expect((await processed(userId))).toHaveLength(2);
    expect(await lastSynced(userId)).toBe("2026-12-01T00:00:00+00:00");
    const conn = await admin.from("gmail_connections").select("status").eq("user_id", userId).single();
    expect(conn.data!.status).toBe("expired");

    await saveGmailConnection(admin, userId, "1//new", "u@gmail.com"); // reconnect
    const second = source(fixtureEmails);
    const r2 = await syncUser(deps(userId, second.src));
    expect(r2).toMatchObject({ status: "ok", processed: 17 });
    expect(second.queries[0]).toContain("after:2026/11/29"); // old sync point minus 2 days
    expect(second.gets).toHaveLength(17);
    expect(await txs(userId)).toHaveLength(15);
    expect(await processed(userId)).toHaveLength(19);
    expect(await lastSynced(userId)).not.toBeNull();
  });

  it("stops gracefully when the extractor API fails, leaving that email unprocessed", async () => {
    const userId = await newUser();
    let calls = 0;
    const flaky: Extractor = {
      async extract(email, body, cats) {
        if (++calls === 3) throw new Error("Extraction request failed: 529 overloaded");
        return fixtureExtractor(byId).extract(email, body, cats);
      },
    };
    const r = await syncUser(deps(userId, source(fixtureEmails).src, flaky));
    expect(r.status).toBe("ok");
    expect(r.processed).toBe(2);
    expect(r.error).toMatch(/Extraction request failed/);
    expect(await processed(userId)).toHaveLength(2);
    // Sync point moves to the start (IST) of the failed email's day so the overlap covers it.
    const failedDate = fixtures[2].raw.date;
    expect(new Date((await lastSynced(userId))!).getTime()).toBe(new Date(`${failedDate}T00:00:00+05:30`).getTime());

    const r2 = await syncUser(deps(userId, source(fixtureEmails).src));
    expect(r2).toMatchObject({ status: "ok", processed: 17 });
    expect(r2.error).toBeUndefined();
    expect(await txs(userId)).toHaveLength(15);
  });
});

describe("syncUser: reading several emails at once", () => {
  /** What a run left behind, independent of ids: one line per transaction with its emails. */
  async function shape(userId: string) {
    const rows = await txs(userId);
    const links = await admin.from("transaction_emails").select("transaction_id, processed_emails(gmail_id)").eq("user_id", userId);
    const refunded = new Map(rows.map((t) => [t.id, t.merchant]));
    return rows
      .map((t) => {
        const mails = (links.data ?? [])
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          .filter((l: any) => l.transaction_id === t.id)
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          .map((l: any) => (Array.isArray(l.processed_emails) ? l.processed_emails[0] : l.processed_emails).gmail_id)
          .sort();
        return `${t.occurred_on} ${t.merchant} ${t.kind} ${t.status} ${t.amount_paise}/${t.counted_paise} ${t.needs_check} ${t.refund_of ? refunded.get(t.refund_of) : "-"} [${mails.join(",")}]`;
      })
      .sort();
  }

  it("with 4 lanes ends exactly where a one-by-one run ends", async () => {
    const one = await newUser();
    const four = await newUser();
    const r1 = await syncUser(deps(one, source(fixtureEmails).src));
    const r4 = await syncUser({ ...deps(four, source(fixtureEmails).src), lanes: 4 });
    expect(r4).toEqual(r1);
    expect(await shape(four)).toEqual(await shape(one));
    expect(await lastSynced(four)).toBe(await lastSynced(one));
  });

  it("starts the AI calls of a batch side by side", async () => {
    const userId = await newUser();
    let running = 0;
    let most = 0;
    const slow: Extractor = {
      async extract(email, body, cats) {
        running++;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 20));
        running--;
        return fixtureExtractor(byId).extract(email, body, cats);
      },
    };
    await syncUser({ ...deps(userId, source(fixtureEmails).src, slow), lanes: 4 });
    expect(most).toBe(4);
    expect(await txs(userId)).toHaveLength(15);
  });

  it("an AI failure mid-batch saves the emails before it, none after, and holds the sync point there", async () => {
    const userId = await newUser();
    const oldestFirst = [...fixtureEmails].sort((a, b) => a.date.localeCompare(b.date) || a.gmailId.localeCompare(b.gmailId));
    const bad = oldestFirst[2];
    const flaky: Extractor = {
      async extract(email, body, cats) {
        if (email.gmailId === bad.gmailId) throw new Error("Extraction request failed: 529 overloaded");
        return fixtureExtractor(byId).extract(email, body, cats);
      },
    };
    const r = await syncUser({ ...deps(userId, source(fixtureEmails).src, flaky), lanes: 4 });
    expect(r.processed).toBe(2);
    expect(r.error).toMatch(/Extraction request failed/);
    expect((await processed(userId)).map((p) => p.gmail_id).sort()).toEqual([oldestFirst[0].gmailId, oldestFirst[1].gmailId].sort());
    expect(new Date((await lastSynced(userId))!).getTime()).toBe(new Date(`${bad.date}T00:00:00+05:30`).getTime());

    const r2 = await syncUser({ ...deps(userId, source(fixtureEmails).src), lanes: 4 });
    expect(r2).toMatchObject({ status: "ok", processed: 17 });
    expect(await txs(userId)).toHaveLength(15);
  });

  it("a Gmail auth error mid-batch expires the connection after saving the emails before it", async () => {
    const userId = await newUser();
    await markSynced(admin, userId, "2026-12-01T00:00:00.000Z");
    const first = source(fixtureEmails, { authErrorOnGet: 3 });
    const r = await syncUser({ ...deps(userId, first.src), lanes: 1 });
    const parallel = await newUser();
    await markSynced(admin, parallel, "2026-12-01T00:00:00.000Z");
    const oldestFirst = [...fixtureEmails].sort((a, b) => a.date.localeCompare(b.date) || a.gmailId.localeCompare(b.gmailId));
    // The fake mailbox ignores the search, so the third email fetched one-by-one is the third oldest.
    const third = oldestFirst[2].gmailId;
    const src: GmailSource = {
      listIds: source(fixtureEmails).src.listIds,
      async get(id) {
        if (id === third) throw new GmailAuthError();
        return fixtureEmails.find((e) => e.gmailId === id)!;
      },
    };
    const r4 = await syncUser({ ...deps(parallel, src), lanes: 4 });
    expect(r4).toMatchObject({ status: "expired", processed: r.processed });
    expect((await processed(parallel)).length).toBe((await processed(userId)).length);
    expect(await lastSynced(parallel)).toBe("2026-12-01T00:00:00+00:00");
  });
});

function mail(over: Partial<RawEmail> & { gmailId: string }): RawEmail {
  return { from: "Alerts <alerts@hdfcbank.net>", subject: "Alert", date: "2026-12-01", text: "body", html: null, ...over };
}
function ex(over: Partial<Extraction>): Extraction {
  return {
    is_money_event: true, kind: "debit", amount_rupees: 120, date: null, merchant: "Chai Point", category: null,
    payment_method: null, last4: null, order_ref: null, to_person: false, recurring: false, cycle: "none",
    next_renewal: null, trial_ends: null, confidence: "high", ...over,
  };
}

describe("syncUser: edge cases", () => {
  it("two ref-less alerts from the same bank a day apart are two purchases, flagged", async () => {
    const userId = await newUser();
    const emails = [
      mail({ gmailId: "t1", date: "2026-12-01" }),
      mail({ gmailId: "t2", date: "2026-12-02" }),
    ];
    const r = await syncUser(deps(userId, source(emails).src, fixtureExtractor({ t1: ex({}), t2: ex({}) })));
    expect(r).toMatchObject({ processed: 2, added: 2, linked: 0 });
    const rows = await txs(userId);
    expect(rows).toHaveLength(2);
    expect(rows.map((t) => t.needs_check)).toEqual([false, true]);
    expect(r.flagged).toBe(1);
    const links = await admin.from("transaction_emails").select("transaction_id").eq("user_id", userId);
    expect(new Set(links.data!.map((l) => l.transaction_id)).size).toBe(2);
  });

  it("still links the same purchase seen by two different senders, setting order ref and merchant", async () => {
    const userId = await newUser();
    const emails = [
      mail({ gmailId: "b1", date: "2026-12-01" }),
      mail({ gmailId: "b2", date: "2026-12-02", from: "Shop <noreply@shop.in>" }),
    ];
    const r = await syncUser(deps(userId, source(emails).src, fixtureExtractor({
      b1: ex({ merchant: null }),
      b2: ex({ kind: "receipt", merchant: "Chai Point", order_ref: "ORD-1" }),
    })));
    expect(r).toMatchObject({ processed: 2, added: 1, linked: 1 });
    const rows = await txs(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ merchant: "Chai Point", merchant_key: "chaipoint", order_ref: "ORD-1" });
  });

  it("marks null extractions and absurd amounts failed, never as transactions; keeps no email text", async () => {
    const userId = await newUser();
    const emails = [
      mail({ gmailId: "f1", date: "2026-12-01", text: "x".repeat(5000) }),
      mail({ gmailId: "f2", date: "2026-12-02", text: "y".repeat(5000) }),
    ];
    const r = await syncUser(deps(userId, source(emails).src, fixtureExtractor({ f2: ex({ amount_rupees: 0 }) })));
    expect(r).toMatchObject({ processed: 2, added: 0 });
    const pe = await processed(userId);
    expect(pe.map((p) => p.status)).toEqual(["failed", "failed"]);
    for (const p of pe) {
      expect(p.excerpt).toBeNull();
      for (const v of Object.values(p)) if (typeof v === "string") expect(v.length).toBeLessThanOrEqual(300);
    }
    expect(await txs(userId)).toHaveLength(0);
  });

  it("applies a merchant rule's category", async () => {
    const userId = await newUser();
    const cats = await admin.from("categories").select("id, name").eq("user_id", userId);
    const going = cats.data!.find((c) => c.name === "Going out")!.id;
    await admin.from("merchant_rules").insert({ user_id: userId, merchant_key: "chaipoint", category_id: going });
    await syncUser(deps(userId, source([mail({ gmailId: "r1" })]).src, fixtureExtractor({ r1: ex({}) })));
    expect((await txs(userId))[0].category_id).toBe(going);
  });

  it("returns expired and leaves last_synced_at when listing fails with an auth error", async () => {
    const userId = await newUser();
    await markSynced(admin, userId, "2026-12-01T00:00:00.000Z");
    const src: GmailSource = { listIds: async () => { throw new GmailAuthError(); }, get: async () => { throw new Error("no"); } };
    const r = await syncUser(deps(userId, src));
    expect(r).toMatchObject({ status: "expired", processed: 0 });
    expect(await lastSynced(userId)).toBe("2026-12-01T00:00:00+00:00");
  });
});

describe("syncUser: poison emails and failure handling", () => {
  it("a permanently unextractable email is marked failed, later emails still ingest, sync advances", async () => {
    const userId = await newUser();
    let calls = 0;
    const ex3: Extractor = {
      async extract(email, body, cats) {
        return ++calls === 3 ? null : fixtureExtractor(byId).extract(email, body, cats);
      },
    };
    const r = await syncUser(deps(userId, source(fixtureEmails).src, ex3));
    expect(r.status).toBe("ok");
    expect(r.error).toBeUndefined();
    expect(r.processed).toBe(19);
    const pe = await processed(userId);
    expect(pe.find((p) => p.gmail_id === fixtures[2].raw.gmailId)!.status).toBe("failed");
    expect(pe.filter((p) => p.status === "failed")).toHaveLength(1);
    expect(await lastSynced(userId)).toBe("2026-12-10T08:00:00+00:00");
  });

  it("a get() that throws a parse error writes a failed row and does not block the sync point", async () => {
    const userId = await newUser();
    const { src } = source(fixtureEmails);
    const bad: GmailSource = {
      listIds: src.listIds,
      get: async (id) => {
        if (id === "fx-0004") throw new Error("Gmail message fx-0004 has no valid date");
        return src.get(id);
      },
    };
    const r = await syncUser(deps(userId, bad));
    expect(r.error).toBeUndefined();
    expect(r.processed).toBe(19);
    const row = (await processed(userId)).find((p) => p.gmail_id === "fx-0004")!;
    expect(row).toMatchObject({ status: "failed", sender: null, excerpt: null });
    expect(await lastSynced(userId)).toBe("2026-12-10T08:00:00+00:00");
    const again = source(fixtureEmails);
    expect((await syncUser(deps(userId, again.src))).processed).toBe(0);
  });

  it("a transient Gmail error on get() stops the run, writes no row, keeps the sync point, and retries next run", async () => {
    const userId = await newUser();
    await markSynced(admin, userId, "2026-12-01T00:00:00.000Z");
    const { src } = source(fixtureEmails);
    const third = fixtures[2].raw.gmailId;
    const gets: string[] = [];
    const flaky: GmailSource = {
      listIds: src.listIds,
      get: async (id) => {
        gets.push(id);
        if (id === third) throw new GmailTransientError("Gmail request failed (503)", 503);
        return src.get(id);
      },
    };
    const r = await syncUser(deps(userId, flaky));
    expect(r.status).toBe("ok");
    expect(r.processed).toBe(2);
    expect(r.error).toMatch(/503/);
    expect(gets).toHaveLength(3); // stopped, did not hammer the API
    expect((await processed(userId)).map((p) => p.gmail_id)).not.toContain(third);
    expect(await lastSynced(userId)).toBe("2026-12-01T00:00:00+00:00");

    const r2 = await syncUser(deps(userId, source(fixtureEmails).src));
    expect(r2).toMatchObject({ status: "ok", processed: 17 });
    expect(r2.error).toBeUndefined();
    expect(await processed(userId)).toHaveLength(19);
    expect((await processed(userId)).filter((p) => p.status === "failed")).toHaveLength(0);
  });

  it("a transient listIds failure stops the run with last_synced_at unchanged", async () => {
    const userId = await newUser();
    await markSynced(admin, userId, "2026-12-01T00:00:00.000Z");
    const src: GmailSource = { listIds: async () => { throw new GmailTransientError("down", 500); }, get: async () => { throw new Error("no"); } };
    const r = await syncUser(deps(userId, src));
    expect(r).toMatchObject({ status: "ok", processed: 0 });
    expect(r.error).toMatch(/down/);
    expect(await lastSynced(userId)).toBe("2026-12-01T00:00:00+00:00");
  });

  it("a planner throw writes a failed row and continues", async () => {
    const userId = await newUser();
    const del = await admin.from("categories").delete().eq("user_id", userId).eq("name", "Other");
    expect(del.error).toBeNull(); // planner needs "Other" for transaction kinds
    const emails = [mail({ gmailId: "p1", date: "2026-12-01" }), mail({ gmailId: "p2", date: "2026-12-02", text: "none" })];
    const none = ex({ is_money_event: false, kind: "none", amount_rupees: null, merchant: null });
    const r = await syncUser(deps(userId, source(emails).src, fixtureExtractor({ p1: ex({}), p2: none })));
    expect(r.error).toBeUndefined();
    expect(r.processed).toBe(2);
    const pe = await processed(userId);
    expect(pe.find((p) => p.gmail_id === "p1")!.status).toBe("failed");
    expect(pe.find((p) => p.gmail_id === "p2")!.status).toBe("skipped");
    expect(await lastSynced(userId)).toBe("2026-12-10T08:00:00+00:00");
  });

  it("undoes every write of an email when a later write fails, and applies it exactly once on retry", async () => {
    const userId = await newUser();
    const e5 = fixtureEmails.find((e) => e.gmailId === "fx-0005")!;
    const e6 = fixtureEmails.find((e) => e.gmailId === "fx-0006")!;
    await syncUser(deps(userId, source([e5]).src));
    const before = await txs(userId);
    expect(before).toHaveLength(1);

    // Make the final write (the email link insert) fail.
    let armed = true;
    const flaky = new Proxy(admin, {
      get(target, prop, recv) {
        if (prop === "from") {
          return (table: string) =>
            armed && table === "transaction_emails"
              ? { insert: async () => ({ data: null, error: new Error("boom") }) }
              : target.from(table);
        }
        return Reflect.get(target, prop, recv);
      },
    });
    const r = await syncUser({ ...deps(userId, source([e5, e6]).src), admin: flaky });
    expect(r.processed).toBe(0);
    expect(r.error).toMatch(/boom/);
    expect((await processed(userId)).map((p) => p.gmail_id)).toEqual(["fx-0005"]);
    const mid = await txs(userId);
    expect(mid).toHaveLength(1);
    expect(mid[0]).toMatchObject({ id: before[0].id, status: "active", counted_paise: before[0].counted_paise });
    expect(new Date((await lastSynced(userId))!).getTime()).toBe(new Date(`${e6.date}T00:00:00+05:30`).getTime());

    armed = false;
    const r2 = await syncUser(deps(userId, source([e5, e6]).src));
    expect(r2).toMatchObject({ processed: 1, added: 1 });
    const after = await txs(userId);
    expect(after).toHaveLength(2);
    expect(after.find((t) => t.id === before[0].id)!.status).toBe("refunded");
    expect(after.filter((t) => t.kind === "refund")).toHaveLength(1);
    expect((await processed(userId))).toHaveLength(2);
  });

  it("a duplicate refund email links to the first refund and flags it for checking", async () => {
    const userId = await newUser();
    const emails = [
      mail({ gmailId: "d0", date: "2026-12-01", from: "Shop <o@shop.in>" }),
      mail({ gmailId: "d1", date: "2026-12-03", from: "Shop <r@shop.in>" }),
      mail({ gmailId: "d2", date: "2026-12-03", from: "Shop <r2@shop.in>" }),
    ];
    const buy = ex({ kind: "receipt", amount_rupees: 500, merchant: "Shop", order_ref: "ORD-9" });
    const refund = ex({ kind: "refund", amount_rupees: 500, merchant: "Shop", order_ref: "ORD-9" });
    const r = await syncUser(deps(userId, source(emails).src, fixtureExtractor({ d0: buy, d1: refund, d2: refund })));
    expect(r).toMatchObject({ processed: 3, added: 2, linked: 1, flagged: 1 });
    const rows = await txs(userId);
    expect(rows).toHaveLength(2);
    expect(rows.find((t) => t.kind === "refund")!.needs_check).toBe(true);
  });

  it("a shop's placed, packed and delivered emails with one order number are one purchase", async () => {
    const userId = await newUser();
    const shop = "Tata 1mg <no-reply@mail.1mg.com>";
    const emails = [
      mail({ gmailId: "mg-1", from: shop, subject: "Order Placed", date: "2026-11-18" }),
      mail({ gmailId: "mg-2", from: shop, subject: "Order Packed", date: "2026-11-19" }),
      mail({ gmailId: "mg-3", from: shop, subject: "Order Delivered", date: "2026-11-22" }),
    ];
    const same = ex({ kind: "receipt", amount_rupees: 1038, merchant: "Tata 1mg", order_ref: "PO26026544665383" });
    const fx: Extractor = { async extract(e) { return { ...same, date: e.date }; } };
    const r = await syncUser({ ...deps(userId, source(emails).src, fx), lanes: 2 });
    expect(r).toMatchObject({ status: "ok", processed: 3, added: 1, linked: 2 });
    const rows = await txs(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].needs_check).toBe(false);
    const links = await admin.from("transaction_emails").select("email_id").eq("transaction_id", rows[0].id);
    expect(links.data).toHaveLength(3);
  });

  it("a spend link blocked by the same-sender guard links to the replanned candidate when there is one", async () => {
    const userId = await newUser();
    // A (bank, no merchant match issue) then B from the same bank next day: B must not link to A.
    const emails = [
      mail({ gmailId: "g1", date: "2026-12-01" }),
      mail({ gmailId: "g2", date: "2026-12-01", from: "Shop <n@shop.in>" }),
      mail({ gmailId: "g3", date: "2026-12-02" }),
    ];
    const r = await syncUser(deps(userId, source(emails).src, fixtureExtractor({ g1: ex({}), g2: ex({ kind: "receipt" }), g3: ex({}) })));
    // g1+g2 are one purchase; g3 is a second bank alert for the same amount: new, flagged, never linked to the blocked target.
    expect(r).toMatchObject({ processed: 3, added: 2, linked: 1, flagged: 1 });
    expect(await txs(userId)).toHaveLength(2);
  });
});

describe("linkTransactionEmail tenant guard", () => {
  it("refuses a transaction or email that belongs to another user", async () => {
    const a = await newUser(false);
    const b = await newUser(false);
    const cat = (await admin.from("categories").select("id").eq("user_id", b).eq("name", "Other").single()).data!.id;
    const txB = (await admin.from("transactions").insert({
      user_id: b, occurred_on: "2026-12-01", amount_paise: 100, counted_paise: 100, kind: "spend", category_id: cat, source: "email",
    }).select("id").single()).data!.id;
    const mk = (user_id: string, gmail_id: string) =>
      admin.from("processed_emails").insert({ user_id, gmail_id, status: "transaction" }).select("id").single();
    const emailA = (await mk(a, "x1")).data!.id;
    const emailB = (await mk(b, "x1")).data!.id;

    await expect(linkTransactionEmail(admin, a, txB, emailA)).rejects.toThrow(/does not belong/);
    await expect(linkTransactionEmail(admin, a, txB, emailB)).rejects.toThrow(/does not belong/);
    await expect(linkTransactionEmail(admin, b, txB, emailA)).rejects.toThrow(/does not belong/);
    expect((await admin.from("transaction_emails").select("*")).data!.filter((l) => l.transaction_id === txB)).toHaveLength(0);
    await linkTransactionEmail(admin, b, txB, emailB);
    expect((await admin.from("transaction_emails").select("user_id").eq("transaction_id", txB)).data).toEqual([{ user_id: b }]);
  });
});

describe("per-user sync lock", () => {
  it("two concurrent syncs: one runs, one is busy, no duplicate rows, lock released", async () => {
    const u = await newUser();
    const mailbox = source(fixtureEmails);
    const [a, b] = await Promise.all([
      syncUser(deps(u, mailbox.src)),
      syncUser(deps(u, mailbox.src)),
    ]);
    expect([a.status, b.status].sort()).toEqual(["busy", "ok"]);
    const before = (await txs(u)).length;
    const again = await syncUser(deps(u, mailbox.src));
    expect(again.status).toBe("ok");
    expect((await txs(u)).length).toBe(before);
    const ids = (await processed(u)).map((p) => p.gmail_id);
    expect(new Set(ids).size).toBe(ids.length);
    const { data } = await admin.from("gmail_connections").select("sync_started_at").eq("user_id", u).single();
    expect(data!.sync_started_at).toBeNull();
  });

  it("a stale lock (over 10 minutes) is taken over; a fresh one is busy", async () => {
    const u = await newUser();
    const fresh = new Date(Date.now() - 60_000).toISOString();
    await admin.from("gmail_connections").update({ sync_started_at: fresh }).eq("user_id", u);
    expect((await syncUser(deps(u, source(fixtureEmails).src))).status).toBe("busy");
    const stale = new Date(Date.now() - 11 * 60_000).toISOString();
    await admin.from("gmail_connections").update({ sync_started_at: stale }).eq("user_id", u);
    expect((await syncUser(deps(u, source(fixtureEmails).src))).status).toBe("ok");
    expect((await claimSyncLock(admin, u)).state).toBe("claimed");
  });

  it("releases the lock when the sync throws", async () => {
    const u = await newUser();
    const boom: Extractor = { async extract() { throw new Error("boom"); } };
    await syncUser(deps(u, source(fixtureEmails).src, boom)).catch(() => {});
    expect((await claimSyncLock(admin, u)).state).toBe("claimed");
  });
});

describe("lock compare-and-clear", () => {
  it("A's release after B took over a stale lock leaves B's lock in place", async () => {
    const u = await newUser();
    const a = await claimSyncLock(admin, u, new Date(Date.now() - 11 * 60_000));
    const b = await claimSyncLock(admin, u);
    expect(a.state).toBe("claimed");
    expect(b.state).toBe("claimed");
    await releaseSyncLock(admin, u, (a as { at: string }).at);
    expect((await claimSyncLock(admin, u)).state).toBe("busy");
    await releaseSyncLock(admin, u, (b as { at: string }).at);
    expect((await claimSyncLock(admin, u)).state).toBe("claimed");
  });
});

describe("syncUser: fixed-pattern readers", () => {
  it("reads a known bank alert without the AI, logs the reader, and keeps the payment method; the rest go to the AI", async () => {
    const u = await newUser();
    const hdfc: RawEmail = {
      gmailId: "parser-hdfc-1", from: "HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>", subject: "A payment was made using your Credit Card",
      date: "2026-12-08",
      text: "Dear Customer, Greetings from HDFC Bank. We would like to inform you that Rs. 118.00 has been debited from your HDFC Bank Credit Card ending 9999 towards Zepto on 08 Dec, 2026 at 13:28:08. (This is a system-generated email.Please do not reply)",
      html: null,
    };
    const other: RawEmail = { gmailId: "parser-other-1", from: "orders@someshop.in", subject: "Order placed", date: "2026-12-08", text: "Total Rs 500", html: null };
    const asked: string[] = [];
    const ai: Extractor = {
      lastModel: () => "test-ai",
      async extract(e) {
        asked.push(e.gmailId);
        return {
          is_money_event: true, kind: "receipt", amount_rupees: 500, date: "2026-12-08", merchant: "Some Shop", category: null, payment_method: null,
          last4: null, order_ref: null, to_person: false, recurring: false, cycle: "none", next_renewal: null, trial_ends: null, confidence: "high",
        } satisfies Extraction;
      },
    };
    const r = await syncUser(deps(u, source([hdfc, other]).src, ai));
    expect(r.status).toBe("ok");
    expect(asked).toEqual(["parser-other-1"]);
    const rows = await txs(u);
    const zepto = rows.find((t) => t.merchant === "Zepto")!;
    expect(zepto).toMatchObject({ amount_paise: 11800, kind: "spend", payment_method: "HDFC credit card ••9999", needs_check: false });
    const log = Object.fromEntries((await processed(u)).map((p) => [p.gmail_id, p.model]));
    expect(log).toEqual({ "parser-hdfc-1": "parser:hdfc-card-spend", "parser-other-1": "test-ai" });
  });
});

describe("syncUser: a bank alert and the shop's receipt are one payment", () => {
  const noAi: Extractor = { lastModel: () => "none", async extract() { throw new Error("the AI should not be asked"); } };
  const hdfcAlert: RawEmail = {
    gmailId: "m-alert", from: "alerts@hdfcbank.bank.in", subject: "A charge just happened on your Credit Card without OTP", date: "2026-12-07",
    text: "Dear Customer, Thank you for using your HDFC Bank Card XX9999 for Rs. 75.0 at APPLESERVICES on 07-12-2026 22:22:54. Authorization code: 012345",
    html: null,
  };
  const appleReceipt: RawEmail = {
    gmailId: "m-receipt", from: "Apple <no_reply@email.apple.com>", subject: "Your receipt from Apple.", date: "2026-12-08",
    text: "# Tax Invoice\n\n8 December 2026\n\nOrder ID:\n\nAB12CD34EF\n\nApple Account:\n\ntest@example.com\n\n| | iCloud iCloud+ with 50 GB of storage (Monthly) SAC: 998439 Renews 8 January 2027 | ₹75.00 |\n\nVisa •••• 9999\n\n₹75.00",
    html: null,
  };
  const autopayNotice: RawEmail = {
    gmailId: "m-mandate", from: "alerts@hdfcbank.bank.in", subject: "View: Account update for your HDFC Bank A/c", date: "2026-12-07",
    text: "Dear Customer, Greetings from HDFC Bank! Your Apple Distribution International Limited bill, set up through E-mandate (Auto payment), has been successfully paid using your HDFC Bank Credit Card ending 9999. Transaction Details: Amount: INR 75.00 Date: 07/12/2026 Mandate ID: AbC",
    html: null,
  };

  it("in either order, with HDFC's autopay notice too: one entry, the shop's name, confirmed by the bank", async () => {
    for (const order of [[hdfcAlert, autopayNotice, appleReceipt], [appleReceipt, autopayNotice, hdfcAlert]]) {
      const u = await newUser();
      // Read oldest first by giving each its own run.
      for (const e of order) expect((await syncUser(deps(u, source([e]).src, noAi))).status).toBe("ok");
      const rows = await txs(u);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: "spend", amount_paise: 7500, counted_paise: 7500, merchant: "iCloud iCloud+ with 50 GB of storage",
        has_alert: true, has_receipt: true, payment_method: expect.stringContaining("9999"),
      });
    }
  });

  it("a receipt with no alert counts once and is marked as unconfirmed", async () => {
    const u = await newUser();
    await syncUser(deps(u, source([appleReceipt]).src, noAi));
    expect(await txs(u)).toMatchObject([{ amount_paise: 7500, counted_paise: 7500, has_alert: false, has_receipt: true }]);
  });
});

describe("syncUser: heads-up emails", () => {
  it("a failed payment email is kept as a heads-up (fields only), once", async () => {
    const u = await newUser();
    const failed: RawEmail = {
      gmailId: "m-failed", from: "Netflix <info@account.netflix.com>", subject: "Your payment was unsuccessful", date: "2026-12-07",
      text: "We could not process your payment of ₹649.", html: null,
    };
    const ai = fixtureExtractor({ "m-failed": ex({ is_money_event: false, kind: "none", amount_rupees: null, merchant: null }) });
    await syncUser(deps(u, source([failed]).src, ai));
    await syncUser(deps(u, source([failed]).src, ai));
    const { data } = await admin.from("mail_alerts").select("kind, title, source, amount_paise, received_on").eq("user_id", u);
    expect(data).toEqual([{ kind: "payment_failed", title: "Netflix: a payment did not go through", source: "Netflix", amount_paise: 64900, received_on: "2026-12-07" }]);
  });
});

describe("syncUser: run log", () => {
  it("logs each run: emails read, by fixed pattern vs AI, added", async () => {
    const u = await newUser();
    const hdfc: RawEmail = {
      gmailId: "log-hdfc", from: "alerts@hdfcbank.bank.in", subject: "A charge just happened on your Credit Card without OTP", date: "2026-12-07",
      text: "Thank you for using your HDFC Bank Card XX9999 for Rs. 120.0 at CHAI POINT on 07-12-2026 10:00:00.", html: null,
    };
    const other = mail({ gmailId: "log-other", date: "2026-12-08" });
    await syncUser(deps(u, source([hdfc, other]).src, fixtureExtractor({ "log-other": ex({ merchant: "Blinkit", amount_rupees: 300 }) })));
    const { data } = await admin.from("sync_runs").select("status, emails_read, by_parser, by_ai, added, error").eq("user_id", u);
    expect(data).toEqual([{ status: "ok", emails_read: 2, by_parser: 1, by_ai: 1, added: 2, error: null }]);
  });
});
