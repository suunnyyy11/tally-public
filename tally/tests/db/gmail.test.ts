import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { env } from "./env";
import { decryptToken } from "../../src/lib/crypto/token";
import {
  disconnectGmail, getGmailStatus, loadRefreshToken, markSynced, saveGmailConnection, setGmailStatus,
} from "../../src/lib/data/gmail";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const emails = { a: `ga-${run}@tally.test`, b: `gb-${run}@tally.test` };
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
  process.env.TALLY_TOKEN_KEY = process.env.TALLY_TOKEN_KEY || randomBytes(32).toString("base64");
  const a = await admin.auth.admin.createUser({ email: emails.a, password, email_confirm: true });
  const b = await admin.auth.admin.createUser({ email: emails.b, password, email_confirm: true });
  if (a.error || b.error) throw a.error ?? b.error;
  idA = a.data.user.id;
  idB = b.data.user.id;
  clientA = await signIn(emails.a);
  clientB = await signIn(emails.b);
});

afterAll(async () => {
  expect((await admin.auth.admin.deleteUser(idA)).error).toBeNull();
  expect((await admin.auth.admin.deleteUser(idB)).error).toBeNull();
});

describe("gmail connection", () => {
  it("stores the token encrypted and exposes status only through the view", async () => {
    await saveGmailConnection(admin, idA, "1//refresh-A", "a@gmail.com");

    const raw = await admin.from("gmail_connections").select("refresh_token_enc").eq("user_id", idA).single();
    expect(raw.data!.refresh_token_enc).not.toContain("refresh-A");
    expect(decryptToken(raw.data!.refresh_token_enc, process.env.TALLY_TOKEN_KEY!)).toBe("1//refresh-A");
    expect(await loadRefreshToken(admin, idA)).toBe("1//refresh-A");

    const direct = await clientA.from("gmail_connections").select("*");
    expect(direct.data ?? []).toHaveLength(0);
    expect(direct.error).not.toBeNull();

    const view = await clientA.from("gmail_connection_status").select("*");
    expect(view.error).toBeNull();
    expect(view.data).toHaveLength(1);
    expect(Object.keys(view.data![0]).sort()).toEqual(["backfill_from", "connected_at", "email", "last_synced_at", "read_from", "status", "user_id"]);
    expect(view.data![0]).toMatchObject({ email: "a@gmail.com", status: "connected", last_synced_at: null });

    expect((await clientB.from("gmail_connection_status").select("*")).data).toHaveLength(0);
    expect(await getGmailStatus(clientA)).toEqual({ status: "connected", email: "a@gmail.com", lastSyncedAt: null, readFrom: null, backfillFrom: null });
    expect(await getGmailStatus(clientB)).toBeNull();
  });

  it("authenticated cannot write the table; anon cannot read the view", async () => {
    const ins = await clientB.from("gmail_connections").insert({
      user_id: idB, refresh_token_enc: "x", status: "connected", email: "b@x.com",
    });
    expect(ins.error).not.toBeNull();
    const anon = createClient(env.url, env.anon, { auth: { persistSession: false } });
    const v = await anon.from("gmail_connection_status").select("*");
    expect(v.error).not.toBeNull();
    expect(v.error!.code).toBe("42501");
    expect(v.data ?? []).toHaveLength(0);
  });

  it("updates status, sync time and disconnects", async () => {
    await setGmailStatus(admin, idA, "expired");
    expect((await getGmailStatus(clientA))!.status).toBe("expired");
    await markSynced(admin, idA, "2026-12-01T10:00:00.000Z");
    expect((await getGmailStatus(clientA))!.lastSyncedAt).toBe("2026-12-01T10:00:00+00:00");
    await saveGmailConnection(admin, idA, "1//new", "a@gmail.com");
    expect((await getGmailStatus(clientA))!.status).toBe("connected");
    expect(await loadRefreshToken(admin, idA)).toBe("1//new");
    await disconnectGmail(admin, idA);
    expect(await getGmailStatus(clientA)).toBeNull();
    expect(await loadRefreshToken(admin, idA)).toBeNull();
  });

  it("throws when no connection row matches", async () => {
    await expect(setGmailStatus(admin, idB, "expired")).rejects.toThrow(/No Gmail connection/);
    await expect(markSynced(admin, idB, "2026-12-01T10:00:00.000Z")).rejects.toThrow(/No Gmail connection/);
  });
});

describe("processed_emails and transaction_emails", () => {
  let emailA = "";
  it("A sees own processed emails, not B's; authenticated cannot write", async () => {
    const mk = (user_id: string, gmail_id: string) => ({
      user_id, gmail_id, sender: "x@y.com", subject: "s", received_on: "2026-12-01", excerpt: "e", status: "skipped",
    });
    const a = await admin.from("processed_emails").insert(mk(idA, "g1")).select("id").single();
    expect(a.error).toBeNull();
    emailA = a.data!.id;
    expect((await admin.from("processed_emails").insert(mk(idB, "g1"))).error).toBeNull();
    expect((await admin.from("processed_emails").insert(mk(idA, "g1"))).error?.code).toBe("23505");

    const mine = await clientA.from("processed_emails").select("user_id");
    expect(mine.data).toEqual([{ user_id: idA }]);

    const w = await clientA.from("processed_emails").insert(mk(idA, "g2"));
    expect(w.error).not.toBeNull();
    const u = await clientA.from("processed_emails").update({ subject: "z" }).eq("id", emailA).select();
    expect(u.data ?? []).toHaveLength(0);
  });

  it("rejects an excerpt over 300 chars", async () => {
    const long = await admin.from("processed_emails").insert({
      user_id: idA, gmail_id: "g-long", sender: "s", subject: "s", received_on: "2026-12-01", excerpt: "x".repeat(301), status: "skipped",
    });
    expect(long.error?.code).toBe("23514");
    const ok = await admin.from("processed_emails").insert({
      user_id: idA, gmail_id: "g-300", sender: "s", subject: "s", received_on: "2026-12-01", excerpt: "x".repeat(300), status: "skipped",
    });
    expect(ok.error).toBeNull();
  });

  it("rejects bad status values", async () => {
    const bad = await admin.from("processed_emails").insert({
      user_id: idA, gmail_id: "g3", sender: "s", subject: "s", received_on: "2026-12-01", excerpt: "e", status: "weird",
    });
    expect(bad.error?.code).toBe("23514");
  });

  it("links transactions to emails with select-own RLS and cascade", async () => {
    const cat = (await admin.from("categories").select("id").eq("user_id", idA).eq("name", "Other").single()).data!.id;
    const tx = await admin.from("transactions").insert({
      user_id: idA, occurred_on: "2026-12-01", amount_paise: 500, kind: "spend", category_id: cat, source: "email",
      order_ref: "OD123", confidence: "high",
    }).select("id, order_ref, confidence, refund_of").single();
    expect(tx.error).toBeNull();
    expect(tx.data).toMatchObject({ order_ref: "OD123", confidence: "high", refund_of: null });
    const link = await admin.from("transaction_emails").insert({ user_id: idA, transaction_id: tx.data!.id, email_id: emailA });
    expect(link.error).toBeNull();
    expect((await clientA.from("transaction_emails").select("*")).data).toHaveLength(1);
    expect((await clientB.from("transaction_emails").select("*")).data).toHaveLength(0);
    expect((await clientA.from("transaction_emails").insert({ user_id: idA, transaction_id: tx.data!.id, email_id: emailA })).error).not.toBeNull();

    const refund = await admin.from("transactions").insert({
      user_id: idA, occurred_on: "2026-12-02", amount_paise: 500, kind: "refund", category_id: cat, source: "email",
      refund_of: tx.data!.id,
    }).select("id").single();
    expect(refund.error).toBeNull();
    await admin.from("transactions").delete().eq("id", tx.data!.id);
    const after = await admin.from("transactions").select("refund_of").eq("id", refund.data!.id).single();
    expect(after.data!.refund_of).toBeNull();
    expect((await admin.from("transaction_emails").select("*").eq("user_id", idA)).data).toHaveLength(0);
    const bad = await admin.from("transactions").insert({
      user_id: idA, occurred_on: "2026-12-02", amount_paise: 5, kind: "spend", category_id: cat, source: "email", confidence: "sure",
    });
    expect(bad.error?.code).toBe("23514");
  });
});

describe("requestReadFrom", () => {
  it("moves back to any earlier month within 12, never later or further", async () => {
    const { requestReadFrom } = await import("@/lib/data/gmail");
    const { createClient } = await import("@supabase/supabase-js");
    const { env } = await import("./env");
    const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
    const u = await admin.auth.admin.createUser({ email: `rf-${Date.now()}@example.com`, email_confirm: true });
    const userId = u.data.user!.id;
    const ins = await admin.from("gmail_connections").insert({ user_id: userId, email: "x@y.z", refresh_token_enc: "enc", status: "connected", read_from: "2026-11-01" });
    expect(ins.error).toBeNull();
    expect(await requestReadFrom(admin, userId, "2026-12-11", "2026-12-01")).toBeNull();
    expect(await requestReadFrom(admin, userId, "2026-12-11", "2025-11-01")).toBeNull();
    expect(await requestReadFrom(admin, userId, "2026-12-11", "2026-08-01")).toBe("2026-08-01");
    const { data } = await admin.from("gmail_connections").select("read_from, backfill_from").eq("user_id", userId).single();
    expect(data).toEqual({ read_from: "2026-08-01", backfill_from: "2026-08-01" });
  });
});
