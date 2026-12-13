import { beforeEach, describe, expect, it, vi } from "vitest";

const { save, scope, has, record } = vi.hoisted(() => ({
  save: vi.fn(async (...args: unknown[]) => void args),
  scope: vi.fn(async (...args: unknown[]) => args.length < 0),
  has: vi.fn(async (...args: unknown[]) => args.length < 0),
  record: vi.fn(async (...args: unknown[]) => void args),
}));
vi.mock("@/lib/data/gmail", () => ({ saveGmailConnection: save }));
vi.mock("@/lib/auth/gmail-scope", () => ({ hasGmailScope: scope }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: () => ({}) }));
vi.mock("@/lib/consent", async (orig) => ({ ...(await orig<typeof import("@/lib/consent")>()), hasConsent: has, recordConsent: record }));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    auth: {
      exchangeCodeForSession: async () => ({
        error: null,
        data: {
          user: { id: "u1", email: "a@b.c" },
          session: { provider_token: "at", provider_refresh_token: "rt", user: { id: "u1", email: "a@b.c" } },
        },
      }),
    },
  }),
}));

import { GET } from "@/app/auth/callback/route";
import { NextRequest } from "next/server";
import { CONSENT_VERSION } from "@/lib/consent";

const call = (cookie?: string) =>
  GET(new NextRequest("http://localhost:3000/auth/callback?code=c&gmail=1", cookie ? { headers: { cookie: `tally_consent=${cookie}` } } : undefined));
const cleared = (res: Response) => /tally_consent=;/.test(res.headers.get("set-cookie") ?? "") && /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(res.headers.get("set-cookie") ?? "");

describe("auth callback", () => {
  beforeEach(() => {
    save.mockClear();
    scope.mockReset();
    has.mockReset();
    record.mockClear();
  });

  it("does not save the connection when the Gmail scope was not granted", async () => {
    has.mockResolvedValue(true);
    scope.mockResolvedValue(false);
    const res = await call();
    expect(save).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("/settings?gmail=missing");
  });

  it("saves the connection when the scope was granted and consent is on file", async () => {
    has.mockResolvedValue(true);
    scope.mockResolvedValue(true);
    const res = await call();
    expect(save).toHaveBeenCalledWith({}, "u1", "rt", "a@b.c");
    expect(res.headers.get("location")).toContain("/settings?gmail=connected");
  });

  it("without consent: signs in but does not save the token, and goes to /consent", async () => {
    has.mockResolvedValue(false);
    scope.mockResolvedValue(true);
    const res = await call();
    expect(save).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("/consent?next=/settings");
  });

  it("a cookie with the current version records consent, saves the token and clears the cookie", async () => {
    has.mockResolvedValue(true);
    scope.mockResolvedValue(true);
    const res = await call(CONSENT_VERSION);
    expect(record).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledOnce();
    expect(res.headers.get("location")).toContain("/settings?gmail=connected");
    expect(cleared(res)).toBe(true);
  });

  it("a cookie with an old version records nothing and sends the user to /consent", async () => {
    has.mockResolvedValue(false);
    scope.mockResolvedValue(true);
    const res = await call("1999-01-01");
    expect(record).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("/consent?next=/settings");
    expect(cleared(res)).toBe(true);
  });

  it("if recording consent fails, no token is saved", async () => {
    record.mockRejectedValueOnce(new Error("db down"));
    has.mockResolvedValue(false);
    scope.mockResolvedValue(true);
    const res = await call(CONSENT_VERSION);
    expect(save).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("/consent");
  });
});
