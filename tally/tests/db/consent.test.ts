import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import { CONSENT_VERSION, getConsent, hasConsent, recordConsent } from "../../src/lib/consent";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const emails = { a: `consent-a-${run}@tally.test`, b: `consent-b-${run}@tally.test` };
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
  const a = await admin.auth.admin.createUser({ email: emails.a, password, email_confirm: true });
  const b = await admin.auth.admin.createUser({ email: emails.b, password, email_confirm: true });
  if (a.error || b.error) throw a.error ?? b.error;
  idA = a.data.user.id;
  idB = b.data.user.id;
  clientA = await signIn(emails.a);
  clientB = await signIn(emails.b);
});

afterAll(async () => {
  await admin.auth.admin.deleteUser(idA);
  await admin.auth.admin.deleteUser(idB);
});

describe("user_consents", () => {
  it("starts without consent", async () => {
    expect(await hasConsent(clientA, idA)).toBe(false);
    expect(await getConsent(clientA, idA)).toBeNull();
  });

  it("a user records their own consent and reads it back", async () => {
    await recordConsent(clientA, idA);
    expect(await hasConsent(clientA, idA)).toBe(true);
    const c = await getConsent(clientA, idA);
    expect(c?.version).toBe(CONSENT_VERSION);
    expect(c?.current).toBe(true);
  });

  it("recording twice keeps one row (upsert)", async () => {
    await recordConsent(clientA, idA);
    const { data } = await admin.from("user_consents").select("user_id").eq("user_id", idA);
    expect(data).toHaveLength(1);
  });

  it("cannot read or write another user's consent", async () => {
    expect(await hasConsent(clientB, idA)).toBe(false);
    const ins = await clientB.from("user_consents").insert({ user_id: idA, version: CONSENT_VERSION });
    expect(ins.error).not.toBeNull();
    const upd = await clientB.from("user_consents").update({ version: "x" }).eq("user_id", idA).select();
    expect(upd.data ?? []).toHaveLength(0);
    expect(await hasConsent(clientA, idA)).toBe(true);
  });

  it("anonymous clients see nothing", async () => {
    const anon = createClient(env.url, env.anon, { auth: { persistSession: false } });
    const { data } = await anon.from("user_consents").select("*");
    expect(data ?? []).toHaveLength(0);
  });

  it("a version bump requires consent again, and agreeing again records the new version", async () => {
    await admin.from("user_consents").update({ version: "2000-01-01" }).eq("user_id", idA);
    expect(await hasConsent(clientA, idA)).toBe(false);
    expect((await getConsent(clientA, idA))?.current).toBe(false);
    await recordConsent(clientA, idA);
    expect(await hasConsent(clientA, idA)).toBe(true);
  });

  it("the server sets consented_at, so a client cannot backdate or future-date it", async () => {
    const u = await admin.auth.admin.createUser({ email: `consent-time-${run}@tally.test`, password, email_confirm: true });
    if (u.error) throw u.error;
    const id = u.data.user.id;
    try {
      const c = await signIn(`consent-time-${run}@tally.test`);
      const before = Date.now() - 5000;
      const ins = await c.from("user_consents").insert({ user_id: id, version: CONSENT_VERSION, consented_at: "2000-01-01T00:00:00Z" });
      expect(ins.error).toBeNull();
      const t1 = Date.parse((await getConsent(c, id))!.consentedAt);
      expect(t1).toBeGreaterThan(before);
      const upd = await c.from("user_consents").update({ version: CONSENT_VERSION, consented_at: "2001-01-01T00:00:00Z" }).eq("user_id", id);
      expect(upd.error).toBeNull();
      const t2 = Date.parse((await getConsent(c, id))!.consentedAt);
      expect(t2).toBeGreaterThanOrEqual(t1);
      expect(t2).toBeGreaterThan(before);
    } finally {
      await admin.auth.admin.deleteUser(id);
    }
  });

  it("deleting the account removes the consent row", async () => {
    const u = await admin.auth.admin.createUser({ email: `consent-del-${run}@tally.test`, password, email_confirm: true });
    if (u.error) throw u.error;
    const id = u.data.user.id;
    await admin.from("user_consents").insert({ user_id: id, version: CONSENT_VERSION });
    expect((await admin.from("user_consents").select("user_id").eq("user_id", id)).data).toHaveLength(1);
    const del = await admin.auth.admin.deleteUser(id);
    expect(del.error).toBeNull();
    expect((await admin.from("user_consents").select("user_id").eq("user_id", id)).data).toHaveLength(0);
  });
});
