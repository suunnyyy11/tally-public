import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { selectArgs: [] as unknown[], mode: "up" as "up" | "error" | "throws" | "hang" };
vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => {
    if (state.mode === "throws") throw new Error("NEXT_PUBLIC_SUPABASE_URL is not set");
    return {
      from: () => ({
        select: (...a: unknown[]) => {
          state.selectArgs = a;
          const r = async () => (state.mode === "hang" ? new Promise(() => {}) : state.mode === "error" ? { data: null, error: { message: "secret detail" } } : { data: null, error: null });
          const q = { limit: () => q, abortSignal: () => q, then: (a: (v: unknown) => unknown, b?: (e: unknown) => unknown) => r().then(a, b) };
          return q;
        },
      }),
    };
  },
}));

import { GET } from "@/app/api/health/route";

describe("GET /api/health", () => {
  beforeEach(() => {
    state.mode = "up";
  });
  it("returns only ok and db, uncached", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, db: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
  it.each(["error", "throws"] as const)("db down (%s) gives db:false with 503 and no detail", async (mode) => {
    state.mode = mode;
    const res = await GET();
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: true, db: false });
    expect(text).not.toContain("secret");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("GET /api/health query", () => {
  it("does not ask for a count", async () => {
    state.mode = "up";
    await GET();
    expect(state.selectArgs).toEqual(["id"]);
  });
});

describe("GET /api/health timeout", () => {
  it("answers db:false within a few seconds when the query hangs", async () => {
    state.mode = "hang";
    const t = Date.now();
    const res = await GET();
    expect(res.status).toBe(503);
    expect(Date.now() - t).toBeLessThan(4500);
  }, 8000);
});
