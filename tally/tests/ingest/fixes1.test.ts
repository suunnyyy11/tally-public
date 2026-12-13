import { afterEach, describe, expect, it, vi } from "vitest";
import { hasGmailScope, GMAIL_SCOPE } from "@/lib/auth/gmail-scope";
import { isCronAuthorized } from "@/lib/cron-auth";
import { revokeGoogleToken } from "@/lib/data/gmail";
import { GmailAuthError, GmailTransientError, googleGmailSource } from "@/lib/ingest/gmail";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

describe("hasGmailScope", () => {
  it("true when the gmail.readonly scope was granted", async () => {
    const f = vi.fn(async () => json({ scope: `openid email ${GMAIL_SCOPE}` })) as unknown as typeof fetch;
    expect(await hasGmailScope("tok", f)).toBe(true);
  });
  it("false when only profile scopes, no token, or Google errors", async () => {
    expect(await hasGmailScope("tok", (async () => json({ scope: "openid email" })) as unknown as typeof fetch)).toBe(false);
    expect(await hasGmailScope(null)).toBe(false);
    expect(await hasGmailScope("tok", (async () => json({}, 400)) as unknown as typeof fetch)).toBe(false);
    expect(await hasGmailScope("tok", (async () => { throw new Error("net"); }) as unknown as typeof fetch)).toBe(false);
  });
});

describe("gmail 403", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("maps insufficient-scope 403 to GmailAuthError", async () => {
    process.env.GOOGLE_CLIENT_ID = "c";
    process.env.GOOGLE_CLIENT_SECRET = "s";
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      url.includes("oauth2") ? json({ access_token: "t" }) : json({ error: { errors: [{ reason: "insufficientPermissions" }] } }, 403)));
    await expect(googleGmailSource("rt").listIds("q")).rejects.toBeInstanceOf(GmailAuthError);
    await expect(googleGmailSource("rt").get("x")).rejects.toBeInstanceOf(GmailAuthError);
  });
});

describe("gmail 403 classification", () => {
  afterEach(() => vi.unstubAllGlobals());
  const with403 = (body: unknown) => {
    process.env.GOOGLE_CLIENT_ID = "c";
    process.env.GOOGLE_CLIENT_SECRET = "s";
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.includes("oauth2") ? json({ access_token: "t" }) : json(body, 403))));
  };
  it("PERMISSION_DENIED status is an auth error", async () => {
    with403({ error: { status: "PERMISSION_DENIED" } });
    await expect(googleGmailSource("rt").get("x")).rejects.toBeInstanceOf(GmailAuthError);
  });
  it("rate limit / quota reasons are transient", async () => {
    for (const reason of ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyQuotaThing"]) {
      with403({ error: { errors: [{ reason }] } });
      const e = await googleGmailSource("rt").get("x").catch((x) => x);
      expect(e).toBeInstanceOf(GmailTransientError);
      expect(e.status).toBe(403);
    }
  });
  it("any other 403 is a plain error (neither auth nor transient)", async () => {
    with403({ error: { errors: [{ reason: "forbidden" }] } });
    const e = await googleGmailSource("rt").get("x").catch((x) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(GmailAuthError);
    expect(e).not.toBeInstanceOf(GmailTransientError);
  });
});

describe("revokeGoogleToken", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("posts the token to Google's revoke endpoint and swallows failures", async () => {
    const f = vi.fn(async () => json({}));
    vi.stubGlobal("fetch", f);
    await revokeGoogleToken("rt-1");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://oauth2.googleapis.com/revoke");
    expect(String(init.body)).toContain("token=rt-1");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    await expect(revokeGoogleToken("rt-1")).resolves.toBeUndefined();
  });
});

describe("isCronAuthorized", () => {
  const prev = process.env.CRON_SECRET;
  afterEach(() => { if (prev === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = prev; });
  const r = (a?: string) => new Request("http://x", { headers: a ? { authorization: a } : {} });
  it("checks the bearer secret", () => {
    process.env.CRON_SECRET = "abc";
    expect(isCronAuthorized(r("Bearer abc"))).toBe(true);
    expect(isCronAuthorized(r("Bearer abd"))).toBe(false);
    expect(isCronAuthorized(r())).toBe(false);
    delete process.env.CRON_SECRET;
    expect(isCronAuthorized(r("Bearer undefined"))).toBe(false);
  });
});
