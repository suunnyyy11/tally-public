import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CONSENT_COOKIE,
  CONSENT_VERSION,
  consentCookieOptions,
  consentPath,
  formatConsentDate,
  getConsent,
  hasConsent,
  recordConsent,
} from "@/lib/consent";
import { safeFrom } from "@/lib/nav";

function fakeSb(row: { version: string; consented_at: string } | null, error: unknown = null) {
  const upsert = vi.fn(async () => ({ error }));
  const maybeSingle = vi.fn(async () => ({ data: row, error }));
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select, upsert }));
  return { sb: { from } as unknown as SupabaseClient, from, upsert, eq };
}

describe("consent lib", () => {
  it("pins the version and cookie name", () => {
    expect(CONSENT_VERSION).toBe("2026-12-10");
    expect(CONSENT_COOKIE).toBe("tally_consent");
  });

  it("hasConsent is true only for the current version", async () => {
    expect(await hasConsent(fakeSb({ version: CONSENT_VERSION, consented_at: "2026-12-10T00:00:00Z" }).sb, "u1")).toBe(true);
    expect(await hasConsent(fakeSb({ version: "2026-01-01", consented_at: "2026-01-01T00:00:00Z" }).sb, "u1")).toBe(false);
    expect(await hasConsent(fakeSb(null).sb, "u1")).toBe(false);
  });

  it("hasConsent throws on a database error rather than guessing", async () => {
    await expect(hasConsent(fakeSb(null, new Error("boom")).sb, "u1")).rejects.toThrow("boom");
  });

  it("getConsent returns the stored row whatever its version", async () => {
    const c = await getConsent(fakeSb({ version: "old", consented_at: "2026-05-01T10:00:00Z" }).sb, "u1");
    expect(c).toEqual({ version: "old", consentedAt: "2026-05-01T10:00:00Z", current: false });
  });

  it("recordConsent upserts the current version for the user", async () => {
    const f = fakeSb(null);
    await recordConsent(f.sb, "u1");
    expect(f.from).toHaveBeenCalledWith("user_consents");
    const [row, opts] = f.upsert.mock.calls[0] as unknown as [Record<string, string>, Record<string, string>];
    expect(row.user_id).toBe("u1");
    expect(row.version).toBe(CONSENT_VERSION);
    expect(Date.parse(row.consented_at)).not.toBeNaN();
    expect(opts).toEqual({ onConflict: "user_id" });
  });

  it("the cookie is short-lived, httpOnly, lax, secure only in production", () => {
    const dev = consentCookieOptions({ NODE_ENV: "development" });
    expect(dev).toMatchObject({ httpOnly: true, sameSite: "lax", maxAge: 600, path: "/", secure: false });
    expect(consentCookieOptions({ NODE_ENV: "production" }).secure).toBe(true);
  });

  it("consentPath builds paths that safeFrom accepts", () => {
    expect(consentPath()).toBe("/consent?next=/settings");
    expect(consentPath("/settings", true)).toBe("/consent?next=/settings&gmail=1");
    expect(safeFrom(consentPath("/settings", true))).not.toBeNull();
  });

  it("formats the date in IST", () => {
    // 20:00 UTC on 9 Dec is already 10 Dec in IST
    expect(formatConsentDate("2026-12-09T20:00:00Z")).toBe("10 Dec 2026");
  });
});
