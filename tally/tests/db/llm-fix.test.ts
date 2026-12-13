import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { env } from "./env";
import { AiConfigError, claudeExtractor, type Extractor } from "../../src/lib/ingest/extract";
import type { GmailSource } from "../../src/lib/ingest/gmail";
import type { RawEmail } from "../../src/lib/ingest/types";
import { syncUser } from "../../src/lib/ingest/sync";
import { createSmsToken, ingestSms } from "../../src/lib/ingest/sms";
import { saveGmailConnection } from "../../src/lib/data/gmail";
import { setSmsDepsForTest } from "../../src/lib/ingest/runtime";
import { POST as smsPOST } from "../../src/app/api/ingest/sms/route";
import { parseSearch, searchTransactions } from "../../src/lib/data/search";
import { claudeBreaker, dbPauseStore, notifyPause, type ClaudePause } from "../../src/lib/ai/fallback";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const created: string[] = [];
const KEY = `test_pause_fix_${run}`;
let n = 0;

beforeAll(() => {
  process.env.TALLY_TOKEN_KEY = process.env.TALLY_TOKEN_KEY || randomBytes(32).toString("base64");
});
afterEach(async () => {
  setSmsDepsForTest(null);
  for (const id of created.splice(0)) await admin.auth.admin.deleteUser(id);
  await admin.from("app_state").delete().eq("key", KEY);
});

async function newUser(connect = false): Promise<string> {
  const u = await admin.auth.admin.createUser({ email: `llmfix-${run}-${n++}@tally.test`, password, email_confirm: true });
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

const CREDIT = new Anthropic.APIError(400, { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }, "400 credit balance is too low", undefined);
const creditClient = { messages: { parse: async () => { throw CREDIT; } } } as unknown as Anthropic;
const SMS = "Rs 120.00 debited from A/c XX1234 to CHAIPOINT on 12-10-26. UPI Ref No 634500000777.";

describe("I1: Claude-only mode, credit ran out", () => {
  it("Gmail sync stops with an error, the sync point stays, no processed_emails row", async () => {
    const u = await newUser(true);
    const point = new Date("2026-10-12T00:00:00+05:30").toISOString();
    await admin.from("gmail_connections").update({ last_synced_at: point }).eq("user_id", u);
    const email: RawEmail = { gmailId: "c1", from: "HDFC <alerts@hdfcbank.net>", subject: "Alert", date: "2026-10-12", text: "Rs 486", html: null };
    const gmail: GmailSource = { async listIds() { return ["c1"]; }, async get() { return email; } };
    const r = await syncUser({ admin, userId: u, gmail, extractor: claudeExtractor(creditClient), today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z" });
    expect(r.error).toMatch(/Extraction request failed/);
    const { data: conn } = await admin.from("gmail_connections").select("last_synced_at").eq("user_id", u).single();
    expect(new Date(conn!.last_synced_at as string).toISOString()).toBe(point);
    const { data: pe } = await admin.from("processed_emails").select("id").eq("user_id", u);
    expect(pe).toEqual([]);
  });

  it("an SMS is queued and its sms_pending row stays", async () => {
    const u = await newUser();
    const r = await ingestSms({ admin, extractor: claudeExtractor(creditClient), now: () => new Date("2026-10-12T16:00:00.000Z"), sleep: async () => {} }, u, SMS, "2026-10-12T15:00:00Z");
    expect(r).toEqual({ kind: "queued" });
    expect((await admin.from("sms_pending").select("text").eq("user_id", u)).data).toEqual([{ text: SMS }]);
    expect((await admin.from("processed_emails").select("id").eq("user_id", u)).data).toEqual([]);
  });
});

describe("M4: the SMS route never loses a message to a config error", () => {
  it("an extractor that cannot be built -> 202, the SMS stays queued", async () => {
    const u = await newUser();
    const t = await createSmsToken(admin, u);
    setSmsDepsForTest({
      admin: () => admin,
      extractor: (): Extractor => { throw new AiConfigError("TALLY_LLM must be one of ..."); },
      now: () => new Date("2026-10-12T16:00:00.000Z"),
      sleep: async () => {},
    });
    const res = await smsPOST(new Request("http://x/api/ingest/sms", {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${t}` },
      body: JSON.stringify({ text: SMS, receivedAt: "2026-10-12T15:00:00Z" }),
    }));
    expect(res.status).toBe(202);
    expect((await admin.from("sms_pending").select("text").eq("user_id", u)).data).toEqual([{ text: SMS }]);
  });
});

describe("M1: atomic breaker trip", () => {
  it("concurrent trips agree on one pause start; a later trip of the same reason keeps it", async () => {
    const store = dbPauseStore(admin, KEY);
    const [a, b] = await Promise.all([
      store.trip("credit", "2026-12-10T10:00:00.000Z", "2026-12-10T16:00:00.000Z"),
      store.trip("credit", "2026-12-10T10:00:01.000Z", "2026-12-10T16:00:01.000Z"),
    ]);
    expect(a.since).toBe(b.since);
    const c = await store.trip("credit", "2026-12-10T17:00:00.000Z", "2026-12-10T23:00:00.000Z");
    expect(c).toEqual({ reason: "credit", since: a.since, at: "2026-12-10T17:00:00.000Z", until: "2026-12-10T23:00:00.000Z" });
    // a different reason starts a new pause
    const d = await store.trip("auth", "2026-12-10T18:00:00.000Z", "2026-12-11T00:00:00.000Z");
    expect(d.since).toBe("2026-12-10T18:00:00.000Z");
  });

  it("clear() only removes the pause it saw", async () => {
    const store = dbPauseStore(admin, KEY);
    await store.trip("credit", "2026-12-10T10:00:00.000Z", "2026-12-10T16:00:00.000Z");
    await store.clear("1999-01-01T00:00:00.000Z");
    expect((await store.get())?.since).toBe("2026-12-10T10:00:00.000Z");
    await store.clear("2026-12-10T10:00:00.000Z");
    expect(await store.get()).toBeNull();
  });

  it("the breaker notifies with the since the database returned", async () => {
    await dbPauseStore(admin, KEY).trip("credit", "2026-12-10T09:00:00.000Z", "2026-12-10T09:30:00.000Z"); // expired, same episode
    const seen: ClaudePause[] = [];
    const br = claudeBreaker(dbPauseStore(admin, KEY), { now: () => new Date("2026-12-10T10:00:00.000Z"), onPause: async (p) => { seen.push(p); }, log: () => {} });
    const p = await br.trip("credit");
    await br.notify(p, "local");
    expect(seen.map((x) => x.since)).toEqual(["2026-12-10T09:00:00.000Z"]);
  });

  it("app_state trip function is not callable by users", async () => {
    const u = await newUser();
    const c = await signedIn(u);
    const r = await c.rpc("claude_pause_trip", { p_key: KEY, p_reason: "credit", p_now: "2026-12-10T10:00:00.000Z", p_until: "2026-12-10T16:00:00.000Z" });
    expect(r.error).not.toBeNull();
    expect(await dbPauseStore(admin, KEY).get()).toBeNull();
  });
});

describe("I3: notice copy when the local model is unreachable", () => {
  it("credit and key variants, deduped separately from the local notice", async () => {
    const u = await newUser();
    const p: ClaudePause = { reason: "credit", since: "2026-12-10T10:00:00.000Z", until: "2026-12-10T16:00:00.000Z" };
    expect(await notifyPause(admin, p, "down", [u])).toBe(1);
    expect(await notifyPause(admin, p, "down", [u])).toBe(0);
    expect(await notifyPause(admin, p, "local", [u])).toBe(1);
    expect(await notifyPause(admin, { ...p, reason: "auth", since: "2026-12-11T10:00:00.000Z" }, "down", [u])).toBe(1);
    const { data } = await admin.from("notifications").select("body").eq("user_id", u).eq("kind", "ai").order("created_at");
    expect(data!.map((r) => r.body).sort()).toEqual([
      "Claude credits ran out — email reading resumes when you add credits.",
      "Claude credits ran out — using your local AI for now. Add credits and Tally switches back by itself.",
      "Your Claude key stopped working — email reading resumes when you update it.",
    ]);
  });
});

describe("M8: quoted phrase + number", () => {
  it('"Jan Aushadhi" 99 -> the phrase AND (amount 99 or merchant contains 99)', async () => {
    const u = await newUser();
    const { data: cats } = await admin.from("categories").select("id, name").eq("user_id", u);
    const other = cats!.find((c) => c.name === "Other")!.id;
    const add = async (merchant: string, paise: number) => {
      const { error } = await admin.from("transactions").insert({
        user_id: u, occurred_on: "2026-12-05", amount_paise: paise, counted_paise: paise, kind: "spend", merchant, category_id: other, source: "quick",
      });
      if (error) throw error;
    };
    await add("Jan Aushadhi Kendra", 9900);
    await add("Jan Aushadhi 99", 5000);
    await add("Jan Aushadhi Kendra", 20000);
    await add("Apollo", 9900);
    const rows = await searchTransactions(await signedIn(u), parseSearch({ q: '"Jan Aushadhi" 99' }, { today: "2026-12-10" }));
    expect(rows.map((r) => `${r.merchant}:${r.amountPaise}`).sort()).toEqual(["Jan Aushadhi 99:5000", "Jan Aushadhi Kendra:9900"]);
  });
});
