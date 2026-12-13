import { describe, expect, it } from "vitest";
import { reach } from "@/lib/client/reach";

describe("reach", () => {
  it("returns the action's result when the call succeeds", async () => {
    await expect(reach(async () => ({ ok: true as const, n: 3 }))).resolves.toEqual({ ok: true, n: 3 });
  });

  it("returns null instead of throwing when the connection drops", async () => {
    await expect(reach(async () => { throw new TypeError("Failed to fetch"); })).resolves.toBeNull();
  });

  it("returns null for any other thrown error, so the page never crashes", async () => {
    await expect(reach(async () => { throw new Error("boom"); })).resolves.toBeNull();
  });

  it("lets a Next.js redirect through so navigation still happens", async () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    await expect(reach(async () => { throw redirect; })).rejects.toBe(redirect);
  });
});
