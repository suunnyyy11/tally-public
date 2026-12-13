import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSmsDepsForTest, setSyncDepsForTest, type SyncRuntime } from "@/lib/ingest/runtime";
import { POST as cronPost } from "@/app/api/cron/sync/route";
import { POST as syncPost } from "@/app/api/sync/route";
import type { SyncResult } from "@/lib/ingest/sync";

const ok: SyncResult = { status: "ok", processed: 2, added: 1, linked: 0, flagged: 0 };

function fake(over: Partial<SyncRuntime> = {}): SyncRuntime & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    currentUserId: async () => "u1",
    connectedUserIds: async () => ["a", "b", "c"],
    syncOne: async (id) => {
      calls.push(id);
      return ok;
    },
    ...over,
  };
}

const req = (auth?: string) =>
  new Request("http://x/api/cron/sync", { method: "POST", headers: auth ? { authorization: auth } : {} });

describe("POST /api/cron/sync", () => {
  const prev = process.env.CRON_SECRET;
  beforeEach(() => {
    process.env.CRON_SECRET = "s3cret-value";
  });
  afterEach(() => {
    setSyncDepsForTest(null);
    if (prev === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prev;
  });

  it("401 without header", async () => {
    const rt = fake();
    setSyncDepsForTest(rt);
    expect((await cronPost(req())).status).toBe(401);
    expect(rt.calls).toEqual([]);
  });
  it("401 with wrong secret (same and different length)", async () => {
    setSyncDepsForTest(fake());
    expect((await cronPost(req("Bearer s3cret-valuX"))).status).toBe(401);
    expect((await cronPost(req("Bearer nope"))).status).toBe(401);
  });
  it("401 when CRON_SECRET is unset, even for 'Bearer undefined' / 'Bearer '", async () => {
    delete process.env.CRON_SECRET;
    const rt = fake();
    setSyncDepsForTest(rt);
    expect((await cronPost(req("Bearer undefined"))).status).toBe(401);
    expect((await cronPost(req("Bearer "))).status).toBe(401);
    expect(rt.calls).toEqual([]);
  });
  it("200 with the right secret and syncs every connected user", async () => {
    const rt = fake();
    setSyncDepsForTest(rt);
    const res = await cronPost(req("Bearer s3cret-value"));
    expect(res.status).toBe(200);
    expect(rt.calls).toEqual(["a", "b", "c"]);
    const body = await res.json();
    expect(body.results).toHaveLength(3);
  });
  it("one user's failure does not stop the others", async () => {
    const calls: string[] = [];
    setSyncDepsForTest(
      fake({
        syncOne: async (id) => {
          calls.push(id);
          if (id === "b") throw new Error("boom");
          return ok;
        },
      }),
    );
    const res = await cronPost(req("Bearer s3cret-value"));
    expect(res.status).toBe(200);
    expect(calls).toEqual(["a", "b", "c"]);
    const body = await res.json();
    expect(body.results[1].error).toBeTruthy();
    expect(body.results[2].status).toBe("ok");
  });
});

describe("POST /api/cron/sync: per-user deadline keeps a worst-case email in reserve", () => {
  const saved = { CRON_SECRET: process.env.CRON_SECRET, TALLY_LLM: process.env.TALLY_LLM, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
  afterEach(() => {
    vi.restoreAllMocks();
    setSyncDepsForTest(null);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  it("shares the time left (less 60 s) between the users waiting, and skips a user with under 60 s left", async () => {
    process.env.CRON_SECRET = "s3cret-value";
    process.env.TALLY_LLM = "anthropic";
    process.env.ANTHROPIC_API_KEY = "test-key-not-used";
    let t = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => t);
    const deadlines: Array<[string, number | undefined]> = [];
    const step: Record<string, number> = { a: 185_000, b: 50_000, c: 0 };
    setSyncDepsForTest(
      fake({
        connectedUserIds: async () => ["a", "b", "c"],
        syncOne: async (id, opts) => {
          deadlines.push([id, opts?.deadlineMs]);
          t += step[id];
          return ok;
        },
      }),
    );
    const res = await cronPost(req("Bearer s3cret-value"));
    // budget 285 s: a gets a third of 225 s = 75 s; b starts with 100 s left: half of 40 s is under the 30 s floor,
    // so 30 s; then 50 s left: c waits.
    expect(deadlines).toEqual([["a", 75_000], ["b", 30_000]]);
    expect((await res.json()).remaining).toBe(1);
  });

  it("M4: a bad AI config falls back to the 60 s budget and still runs the SMS drain", async () => {
    process.env.CRON_SECRET = "s3cret-value";
    process.env.TALLY_LLM = "not-a-provider";
    let t = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => t);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deadlines: Array<[string, number | undefined]> = [];
    setSyncDepsForTest(fake({ connectedUserIds: async () => ["a"], syncOne: async (id, opts) => { deadlines.push([id, opts?.deadlineMs]); t += 1000; return ok; } }));
    const drained: string[] = [];
    const admin = {
      from: () => ({ select: () => ({ order: () => ({ limit: async () => { drained.push("listed"); return { data: [], error: null }; } }) }) }),
    };
    setSmsDepsForTest({ admin: () => admin as never, extractor: () => { throw new Error("bad config"); }, now: () => new Date() });
    try {
      const res = await cronPost(req("Bearer s3cret-value"));
      expect(res.status).toBe(200);
      // A lone user gets the whole 285 s less the 60 s reserve.
      expect(deadlines).toEqual([["a", 225_000]]);
      expect(drained).toEqual(["listed"]);
    } finally {
      setSmsDepsForTest(null);
    }
  });

  it("holds back the local model's worst case (140 s) with TALLY_LLM=ollama", async () => {
    process.env.CRON_SECRET = "s3cret-value";
    process.env.TALLY_LLM = "ollama";
    let t = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => t);
    const deadlines: Array<[string, number | undefined]> = [];
    setSyncDepsForTest(
      fake({
        connectedUserIds: async () => ["a", "b"],
        syncOne: async (id, opts) => {
          deadlines.push([id, opts?.deadlineMs]);
          t += 100_000;
          return ok;
        },
      }),
    );
    const res = await cronPost(req("Bearer s3cret-value"));
    // budget 285 s: a gets half of 285 - 140 = 72.5 s; then 185 s left, b gets 45 s; then 85 s left (< 140 s) stops.
    expect(deadlines).toEqual([["a", 72_500], ["b", 45_000]]);
    expect((await res.json()).remaining).toBe(0);
  });
});

describe("POST /api/sync", () => {
  afterEach(() => setSyncDepsForTest(null));
  it("401 when signed out", async () => {
    setSyncDepsForTest(fake({ currentUserId: async () => null }));
    expect((await syncPost()).status).toBe(401);
  });
  it("409 not_connected when the user has no Gmail connection", async () => {
    setSyncDepsForTest(fake({ syncOne: async () => null }));
    const res = await syncPost();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "not_connected" });
  });
  it("409 sync_running when a sync is already running", async () => {
    setSyncDepsForTest(fake({ syncOne: async () => ({ ...ok, status: "busy" }) }));
    const res = await syncPost();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "sync_running" });
  });
  it("returns the sync result", async () => {
    setSyncDepsForTest(fake());
    const res = await syncPost();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ok);
  });
  it("500 JSON when the sync throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setSyncDepsForTest(fake({ syncOne: async () => { throw new Error("x"); } }));
    expect((await syncPost()).status).toBe(500);
  });
});
