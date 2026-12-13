import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null,
  consented: false,
  cookieSet: vi.fn(),
  record: vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => undefined),
  oauthUrl: "https://accounts.example/o",
  signIn: vi.fn(),
  createToken: vi.fn(async () => "tok"),
}));

class Redirect extends Error {
  constructor(public url: string) {
    super(`REDIRECT:${url}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({ set: h.cookieSet }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    auth: {
      getUser: async () => ({ data: { user: h.user } }),
      signInWithOAuth: async (a: unknown) => {
        h.signIn(a);
        return { data: { url: h.oauthUrl }, error: null };
      },
    },
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: () => ({}) }));
vi.mock("@/lib/consent", async (orig) => {
  const real = await orig<typeof import("@/lib/consent")>();
  return { ...real, hasConsent: async () => h.consented, recordConsent: h.record };
});
vi.mock("@/lib/ingest/sms", () => ({ createSmsToken: h.createToken, revokeSmsToken: async () => undefined }));
vi.mock("@/lib/ingest/runtime", () => ({
  getSyncRuntime: () => ({ currentUserId: async () => h.user?.id ?? null }),
  INTERACTIVE_SYNC_MS: 1,
}));

import { signInWithGoogleAction } from "@/app/login/actions";
import { createSmsTokenAction } from "@/app/(app)/actions";
import { giveConsent } from "@/app/(app)/consent/actions";
import { CONSENT_VERSION } from "@/lib/consent";

async function redirectOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof Redirect) return e.url;
    throw e;
  }
  return "";
}
const form = (o: Record<string, string>) => {
  const f = new FormData();
  Object.entries(o).forEach(([k, v]) => f.set(k, v));
  return f;
};

beforeEach(() => {
  h.user = { id: "u1" };
  h.consented = false;
  h.cookieSet.mockClear();
  h.record.mockClear();
  h.signIn.mockClear();
  h.createToken.mockClear();
  process.env.NEXT_PUBLIC_GOOGLE_SIGNIN = "true";
});

describe("signInWithGoogleAction", () => {
  it("signed out, no tick: refuses server-side and starts nothing", async () => {
    h.user = null;
    expect(await redirectOf(signInWithGoogleAction(form({})))).toBe("/login?error=consent");
    expect(h.signIn).not.toHaveBeenCalled();
    expect(h.cookieSet).not.toHaveBeenCalled();
  });

  it("signed out, ticked: sets the short-lived consent cookie and goes to Google", async () => {
    h.user = null;
    expect(await redirectOf(signInWithGoogleAction(form({ agree: "on" })))).toBe(h.oauthUrl);
    const [name, value, opts] = h.cookieSet.mock.calls[0];
    expect(name).toBe("tally_consent");
    expect(value).toBe(CONSENT_VERSION);
    expect(opts).toMatchObject({ httpOnly: true, sameSite: "lax", maxAge: 600 });
  });

  it("signed in without consent (Settings Connect/Reconnect): redirects to /consent, never to Google", async () => {
    expect(await redirectOf(signInWithGoogleAction(form({})))).toBe("/consent?next=/settings&gmail=1");
    expect(h.signIn).not.toHaveBeenCalled();
  });

  it("signed in with consent: goes to Google with gmail=1", async () => {
    h.consented = true;
    expect(await redirectOf(signInWithGoogleAction(form({})))).toBe(h.oauthUrl);
    expect((h.signIn.mock.calls[0][0] as { options: { redirectTo: string } }).options.redirectTo).toContain("/auth/callback?gmail=1");
  });
});

describe("createSmsTokenAction", () => {
  it("without consent: returns needsConsent (no redirect) and creates no token", async () => {
    expect(await createSmsTokenAction()).toEqual({ ok: false, needsConsent: true });
    expect(h.createToken).not.toHaveBeenCalled();
  });
  it("with consent: creates the token", async () => {
    h.consented = true;
    expect(await createSmsTokenAction()).toEqual({ ok: true, token: "tok" });
  });
});

describe("giveConsent", () => {
  it("a database error goes to /consent?error=1", async () => {
    h.record.mockRejectedValueOnce(new Error("db down"));
    expect(await redirectOf(giveConsent(form({ next: "/settings" })))).toBe("/consent?error=1");
  });
  it("records consent and returns to a validated next (no Google flow)", async () => {
    process.env.NEXT_PUBLIC_GOOGLE_SIGNIN = "false";
    expect(await redirectOf(giveConsent(form({ next: "/settings" })))).toBe("/settings");
    expect(h.record).toHaveBeenCalledOnce();
  });
  it("ignores an unsafe next", async () => {
    process.env.NEXT_PUBLIC_GOOGLE_SIGNIN = "false";
    expect(await redirectOf(giveConsent(form({ next: "//evil.example" })))).toBe("/settings");
    expect(await redirectOf(giveConsent(form({ next: "https://evil.example" })))).toBe("/settings");
  });
  it("with gmail=1 and Google on: starts the Google connect after recording", async () => {
    expect(await redirectOf(giveConsent(form({ next: "/settings", gmail: "1" })))).toBe(h.oauthUrl);
    expect(h.record).toHaveBeenCalledOnce();
    expect((h.signIn.mock.calls[0][0] as { options: { redirectTo: string } }).options.redirectTo).toContain("gmail=1");
  });
  it("signed out: sends to /login and records nothing", async () => {
    h.user = null;
    expect(await redirectOf(giveConsent(form({})))).toBe("/login");
    expect(h.record).not.toHaveBeenCalled();
  });
});
