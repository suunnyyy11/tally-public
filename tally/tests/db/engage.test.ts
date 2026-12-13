import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import {
  confirmSubscription, dismissSubscription, editSubscription, listSubscriptions, upsertDetected,
} from "../../src/lib/data/subscriptions";
import { isPriceRise } from "../../src/lib/suggest/rules";
import type { DetectedSub } from "../../src/lib/subs/detect";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const emails = { a: `eng-a-${run}@tally.test`, b: `eng-b-${run}@tally.test` };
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

const det = (over: Partial<DetectedSub> = {}): DetectedSub => ({
  merchantKey: "netflix", name: "Netflix", amountPaise: 64900, cycle: "monthly", lastChargedOn: "2026-11-05",
  nextRenewal: "2027-01-05", previousAmountPaise: null, trialEndsOn: null, ...over,
});

async function sub(userId: string, key = "netflix") {
  const { data, error } = await admin.from("subscriptions").select("*").eq("user_id", userId).eq("merchant_key", key).single();
  if (error) throw error;
  return data!;
}

describe("upsertDetected", () => {
  it("inserts new subs as detected and is idempotent", async () => {
    await upsertDetected(admin, idA, [det()]);
    await upsertDetected(admin, idA, [det()]);
    const { data } = await admin.from("subscriptions").select("*").eq("user_id", idA);
    expect(data).toHaveLength(1);
    expect(data![0]).toMatchObject({ status: "detected", amount_paise: 64900, cycle: "monthly", next_renewal: "2027-01-05" });
  });

  it("refreshes amount and dates of a detected sub", async () => {
    await upsertDetected(admin, idA, [det({ amountPaise: 74900, previousAmountPaise: 64900, lastChargedOn: "2026-12-05", nextRenewal: "2027-01-05" })]);
    expect(await sub(idA)).toMatchObject({ amount_paise: 74900, previous_amount_paise: 64900, last_charged_on: "2026-12-05" });
  });

  it("never revives a dismissed sub", async () => {
    await upsertDetected(admin, idA, [det({ merchantKey: "spotify", name: "Spotify" })]);
    await clientA.from("subscriptions").update({ status: "dismissed" }).eq("merchant_key", "spotify");
    await upsertDetected(admin, idA, [det({ merchantKey: "spotify", name: "Spotify", lastChargedOn: "2026-12-01", nextRenewal: "2027-01-01" })]);
    await upsertDetected(admin, idA, [det({ merchantKey: "spotify", name: "Spotify", lastChargedOn: "2026-12-01", nextRenewal: "2027-01-01" })]);
    expect((await sub(idA, "spotify")).status).toBe("dismissed");
  });

  it("keeps a confirmed sub's user-edited name and amount, but refreshes dates", async () => {
    await upsertDetected(admin, idA, [det({ merchantKey: "gym", name: "Gym" })]);
    const { error } = await clientA.from("subscriptions").update({ status: "confirmed", name: "My gym", amount_paise: 50000 }).eq("merchant_key", "gym");
    expect(error).toBeNull();
    await upsertDetected(admin, idA, [
      det({ merchantKey: "gym", name: "Gym Pvt", amountPaise: 60000, previousAmountPaise: 50000, lastChargedOn: "2026-12-02", nextRenewal: "2027-01-02" }),
    ]);
    expect(await sub(idA, "gym")).toMatchObject({
      status: "confirmed", name: "My gym", amount_paise: 50000, previous_amount_paise: 50000,
      last_charged_on: "2026-12-02", next_renewal: "2027-01-02",
    });
  });

  it("stores a trial-only sub with no charge date", async () => {
    await upsertDetected(admin, idA, [det({ merchantKey: "notion", name: "Notion", lastChargedOn: null, trialEndsOn: "2026-12-20", nextRenewal: "2026-12-20" })]);
    expect(await sub(idA, "notion")).toMatchObject({ last_charged_on: null, trial_ends_on: "2026-12-20" });
  });
});

describe("subscriptions RLS", () => {
  it("is private to each user", async () => {
    const { data } = await clientB.from("subscriptions").select("*");
    expect(data).toEqual([]);
    const own = await clientA.from("subscriptions").select("*");
    expect(own.data!.length).toBeGreaterThan(0);
  });
  it("lets a user insert only their own rows", async () => {
    const row = { name: "X", merchant_key: "x", amount_paise: 100, cycle: "monthly", next_renewal: "2027-01-01", status: "confirmed" };
    expect((await clientB.from("subscriptions").insert({ ...row, user_id: idA })).error).not.toBeNull();
    expect((await clientB.from("subscriptions").insert({ ...row, user_id: idB })).error).toBeNull();
  });
});

describe("notifications", () => {
  let nid = "";
  beforeAll(async () => {
    const { data, error } = await admin.from("notifications").insert({
      user_id: idA, kind: "renewal", title: "Netflix renews", body: "₹649 on 5 Jan", dedupe_key: `renewal:netflix:${run}`,
    }).select("id").single();
    if (error) throw error;
    nid = data!.id;
  });

  it("cannot be inserted by a user", async () => {
    const r = await clientA.from("notifications").insert({ user_id: idA, kind: "pace", title: "t", body: "b", dedupe_key: `u-${run}` });
    expect(r.error).not.toBeNull();
  });

  it("lets a user read own and not others'", async () => {
    expect((await clientA.from("notifications").select("id")).data!.map((r) => r.id)).toContain(nid);
    expect((await clientB.from("notifications").select("id")).data).toEqual([]);
  });

  it("lets a user set read_at and dismissed_at on own rows", async () => {
    const r = await clientA.from("notifications").update({ read_at: new Date().toISOString() }).eq("id", nid).select("read_at");
    expect(r.error).toBeNull();
    expect(r.data![0].read_at).not.toBeNull();
    const d = await clientA.from("notifications").update({ dismissed_at: new Date().toISOString() }).eq("id", nid).select("dismissed_at");
    expect(d.error).toBeNull();
    expect(d.data![0].dismissed_at).not.toBeNull();
  });

  it("rejects changing other columns", async () => {
    const r = await clientA.from("notifications").update({ title: "hacked" }).eq("id", nid);
    expect(r.error).not.toBeNull();
    const { data } = await admin.from("notifications").select("title").eq("id", nid).single();
    expect(data!.title).toBe("Netflix renews");
  });

  it("does not let another user update it", async () => {
    const r = await clientB.from("notifications").update({ read_at: null }).eq("id", nid).select("id");
    expect(r.data ?? []).toEqual([]);
  });

  it("cannot be deleted by a user", async () => {
    const r = await clientA.from("notifications").delete().eq("id", nid).select("id");
    expect(r.error !== null || (r.data ?? []).length === 0).toBe(true);
  });

  it("dedupes on (user_id, dedupe_key)", async () => {
    const r = await admin.from("notifications").insert({
      user_id: idA, kind: "renewal", title: "again", body: "b", dedupe_key: `renewal:netflix:${run}`,
    });
    expect(r.error).not.toBeNull();
  });

  it("rejects an unknown kind", async () => {
    const r = await admin.from("notifications").insert({ user_id: idA, kind: "spam", title: "t", body: "b", dedupe_key: `k-${run}` });
    expect(r.error).not.toBeNull();
  });
});

describe("recaps", () => {
  it("is service-written and user-readable", async () => {
    const row = { user_id: idA, period: "week", period_start: "2026-12-01", period_end: "2026-12-07", data: { total: 1 }, wording: "Hi" };
    expect((await admin.from("recaps").insert(row)).error).toBeNull();
    expect((await admin.from("recaps").insert(row)).error).not.toBeNull(); // unique
    expect((await clientA.from("recaps").insert({ ...row, period_start: "2026-12-08" })).error).not.toBeNull();
    expect((await clientA.from("recaps").select("*")).data).toHaveLength(1);
    expect((await clientB.from("recaps").select("*")).data).toEqual([]);
  });
});

describe("subscription actions (RLS-scoped)", () => {
  const key = (n: string) => `${n}-${run}`;
  async function seed(userId: string, name: string, status: "detected" | "confirmed" = "detected") {
    await upsertDetected(admin, userId, [det({ merchantKey: key(name), name })]);
    if (status === "confirmed") await admin.from("subscriptions").update({ status }).eq("user_id", userId).eq("merchant_key", key(name));
    return (await sub(userId, key(name))).id as string;
  }

  it("lists in app shape and excludes dismissed", async () => {
    const id = await seed(idA, "listme");
    const gone = await seed(idA, "gone");
    await dismissSubscription(clientA, gone);
    const rows = await listSubscriptions(clientA);
    const row = rows.find((r) => r.id === id)!;
    expect(row).toMatchObject({ merchantKey: key("listme"), name: "listme", amountPaise: 64900, cycle: "monthly", nextRenewal: "2027-01-05", lastChargedOn: "2026-11-05", status: "detected" });
    expect(rows.find((r) => r.id === gone)).toBeUndefined();
  });

  it("confirm moves detected to confirmed", async () => {
    const id = await seed(idA, "conf");
    await confirmSubscription(clientA, id);
    expect((await admin.from("subscriptions").select("status").eq("id", id).single()).data!.status).toBe("confirmed");
  });

  it("edit changes name, amount, cycle and renewal date, and confirms a detected sub", async () => {
    const id = await seed(idA, "edit1");
    await editSubscription(clientA, id, { name: "  My plan ", amountPaise: "799", cycle: "yearly", nextRenewal: "2027-03-01" });
    expect((await admin.from("subscriptions").select("*").eq("id", id).single()).data).toMatchObject({
      name: "My plan", amount_paise: 79900, cycle: "yearly", next_renewal: "2027-03-01", status: "confirmed",
    });
  });

  it("edit rejects amount 'abc' and cycle 'weekly' and changes nothing", async () => {
    const id = await seed(idA, "edit2");
    await expect(editSubscription(clientA, id, { amountPaise: "abc" })).rejects.toThrow(/valid amount/);
    await expect(editSubscription(clientA, id, { cycle: "weekly" as never })).rejects.toThrow(/monthly or yearly/);
    await expect(editSubscription(clientA, id, { nextRenewal: "2027-02-30" })).rejects.toThrow(/date/);
    await expect(editSubscription(clientA, id, { nextRenewal: "next week" })).rejects.toThrow(/date/);
    await expect(editSubscription(clientA, id, { name: "   " })).rejects.toThrow(/name/);
    expect((await admin.from("subscriptions").select("*").eq("id", id).single()).data).toMatchObject({
      name: "edit2", amount_paise: 64900, cycle: "monthly", next_renewal: "2027-01-05", status: "detected",
    });
  });

  it("dismiss hides it from the list and detection never brings it back", async () => {
    const id = await seed(idA, "dism");
    await dismissSubscription(clientA, id);
    await upsertDetected(admin, idA, [det({ merchantKey: key("dism"), name: "dism", lastChargedOn: "2026-12-05" })]);
    expect((await listSubscriptions(clientA)).find((r) => r.id === id)).toBeUndefined();
    expect((await admin.from("subscriptions").select("status").eq("id", id).single()).data!.status).toBe("dismissed");
  });

  it("a dismissed sub cannot be edited or confirmed back", async () => {
    const id = await seed(idA, "dism2");
    await dismissSubscription(clientA, id);
    await expect(editSubscription(clientA, id, { name: "back" })).rejects.toThrow(/not found/i);
    await expect(confirmSubscription(clientA, id)).rejects.toThrow(/not found/i);
    expect((await admin.from("subscriptions").select("status,name").eq("id", id).single()).data).toMatchObject({ status: "dismissed", name: "dism2" });
  });

  it("another user's id: confirm, edit and dismiss change nothing", async () => {
    const id = await seed(idA, "private");
    await expect(confirmSubscription(clientB, id)).rejects.toThrow(/not found/i);
    await expect(editSubscription(clientB, id, { name: "stolen", amountPaise: "1" })).rejects.toThrow(/not found/i);
    await expect(dismissSubscription(clientB, id)).rejects.toThrow(/not found/i);
    expect((await admin.from("subscriptions").select("*").eq("id", id).single()).data).toMatchObject({
      name: "private", amount_paise: 64900, status: "detected",
    });
    expect((await listSubscriptions(clientB)).find((r) => r.id === id)).toBeUndefined();
  });

  it("renaming a zero-amount trial sub works when the amount is not sent", async () => {
    const { error } = await admin.from("subscriptions").insert({
      user_id: idA, merchant_key: key("trial"), name: "Trialco", amount_paise: 0, cycle: "monthly", status: "detected", trial_ends_on: "2026-12-20", next_renewal: "2026-12-20",
    });
    expect(error).toBeNull();
    const id = (await sub(idA, key("trial"))).id as string;
    await editSubscription(clientA, id, { name: "Trial renamed" });
    expect((await admin.from("subscriptions").select("name,amount_paise").eq("id", id).single()).data).toMatchObject({ name: "Trial renamed", amount_paise: 0 });
  });

  it("validates the numeric amount path: zero, fractions, negatives and over the cap", async () => {
    const id = await seed(idA, "numamt");
    for (const bad of [0, -5, 1.5, 1_000_000 * 100 + 1, Number.NaN]) {
      await expect(editSubscription(clientA, id, { amountPaise: bad })).rejects.toThrow(/amount/i);
    }
    await expect(editSubscription(clientA, id, { amountPaise: "1000001" })).rejects.toThrow(/too large/);
    await editSubscription(clientA, id, { amountPaise: 1_000_000 * 100 });
    expect((await sub(idA, key("numamt"))).amount_paise).toBe(1_000_000 * 100);
  });

  it("rejects a name over 40 characters, accepts exactly 40", async () => {
    const id = await seed(idA, "longname");
    await expect(editSubscription(clientA, id, { name: "x".repeat(41) })).rejects.toThrow(/40/);
    await editSubscription(clientA, id, { name: "y".repeat(40) });
    expect((await sub(idA, key("longname"))).name).toBe("y".repeat(40));
  });

  it("confirm is idempotent", async () => {
    const id = await seed(idA, "idem");
    await confirmSubscription(clientA, id);
    await expect(confirmSubscription(clientA, id)).resolves.toBeUndefined();
    expect((await sub(idA, key("idem"))).status).toBe("confirmed");
  });

  it("changing the amount clears previous_amount_paise", async () => {
    const id = await seed(idA, "prev");
    await admin.from("subscriptions").update({ previous_amount_paise: 50000 }).eq("id", id);
    await editSubscription(clientA, id, { name: "prev2" });
    expect((await sub(idA, key("prev"))).previous_amount_paise).toBe(50000);
    await editSubscription(clientA, id, { amountPaise: "700" });
    expect((await sub(idA, key("prev"))).previous_amount_paise).toBeNull();
  });

  it("an edited name and amount survive a detection run", async () => {
    const id = await seed(idA, "survive");
    await editSubscription(clientA, id, { name: "Mine", amountPaise: "500" });
    await upsertDetected(admin, idA, [det({ merchantKey: key("survive"), name: "Theirs", amountPaise: 90000 })]);
    expect(await sub(idA, key("survive"))).toMatchObject({ name: "Mine", amount_paise: 50000, status: "confirmed" });
  });

  it("a user-set renewal date survives detection until a newer charge passes it", async () => {
    const id = await seed(idA, "renew");
    await editSubscription(clientA, id, { nextRenewal: "2027-01-20" });
    expect(await sub(idA, key("renew"))).toMatchObject({ next_renewal: "2027-01-20", renewal_set_by_user: true });
    // Detection with a charge before the stored renewal: user's date is kept.
    await upsertDetected(admin, idA, [det({ merchantKey: key("renew"), lastChargedOn: "2026-12-05", nextRenewal: "2027-01-05" })]);
    expect(await sub(idA, key("renew"))).toMatchObject({ next_renewal: "2027-01-20", renewal_set_by_user: true, last_charged_on: "2026-12-05" });
    // A charge on or after the stored renewal: detection's date wins and the flag resets.
    await upsertDetected(admin, idA, [det({ merchantKey: key("renew"), lastChargedOn: "2027-01-21", nextRenewal: "2027-02-21" })]);
    expect(await sub(idA, key("renew"))).toMatchObject({ next_renewal: "2027-02-21", renewal_set_by_user: false });
  });

  it("a user-set renewal more than 2 cycles past the last charge is released (typo guard)", async () => {
    const id = await seed(idA, "typo");
    await editSubscription(clientA, id, { nextRenewal: "2037-01-05" });
    await upsertDetected(admin, idA, [det({ merchantKey: key("typo"), lastChargedOn: "2026-12-05", nextRenewal: "2027-01-05" })]);
    expect(await sub(idA, key("typo"))).toMatchObject({ next_renewal: "2027-01-05", renewal_set_by_user: false });
    // 2 cycles (62 days) exactly is still fine.
    await editSubscription(clientA, id, { nextRenewal: "2027-02-05" });
    await upsertDetected(admin, idA, [det({ merchantKey: key("typo"), lastChargedOn: "2026-12-05", nextRenewal: "2027-01-05" })]);
    expect(await sub(idA, key("typo"))).toMatchObject({ next_renewal: "2027-02-05", renewal_set_by_user: true });
  });

  it("a user-set amount is not overwritten, and no price rise appears, until a charge differs by the 5%/Rs 10 rule", async () => {
    const id = await seed(idA, "amtflag");
    await editSubscription(clientA, id, { amountPaise: "500" });
    expect(await sub(idA, key("amtflag"))).toMatchObject({ amount_paise: 50000, previous_amount_paise: null, amount_set_by_user: true });
    // Detection re-run with no new charge and a different detected amount: nothing moves.
    await upsertDetected(admin, idA, [det({ merchantKey: key("amtflag"), amountPaise: 64900, previousAmountPaise: 59900 })]);
    expect(await sub(idA, key("amtflag"))).toMatchObject({ amount_paise: 50000, previous_amount_paise: null, amount_set_by_user: true });
    // A new charge close to the user's amount: still the user's.
    await upsertDetected(admin, idA, [det({ merchantKey: key("amtflag"), amountPaise: 50200, previousAmountPaise: 49900, lastChargedOn: "2026-12-05" })]);
    expect(await sub(idA, key("amtflag"))).toMatchObject({ amount_paise: 50000, previous_amount_paise: null, amount_set_by_user: true, last_charged_on: "2026-12-05" });
    // A later charge at a clearly higher price: detection takes over and the rise shows.
    await upsertDetected(admin, idA, [det({ merchantKey: key("amtflag"), amountPaise: 90000, previousAmountPaise: 50200, lastChargedOn: "2027-01-05", nextRenewal: "2027-02-05" })]);
    const row = await sub(idA, key("amtflag"));
    expect(row).toMatchObject({ amount_paise: 90000, previous_amount_paise: 50200, amount_set_by_user: false });
    expect(isPriceRise(Number(row.amount_paise), Number(row.previous_amount_paise))).toBe(true);
  });

  it("editing without an amount leaves amount_set_by_user false", async () => {
    const id = await seed(idA, "noamt");
    await editSubscription(clientA, id, { name: "n" });
    expect((await sub(idA, key("noamt"))).amount_set_by_user).toBe(false);
  });

  it("editing without a renewal date leaves the flag false", async () => {
    const id = await seed(idA, "noflag");
    await editSubscription(clientA, id, { name: "n" });
    expect((await sub(idA, key("noflag"))).renewal_set_by_user).toBe(false);
  });

  it("a user with no subscriptions gets an empty list", async () => {
    const { data, error } = await admin.auth.admin.createUser({ email: `eng-c-${run}@tally.test`, password, email_confirm: true });
    if (error) throw error;
    try {
      expect(await listSubscriptions(await signIn(`eng-c-${run}@tally.test`))).toEqual([]);
    } finally {
      await admin.auth.admin.deleteUser(data.user.id);
    }
  });
});
