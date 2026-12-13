import { describe, expect, it } from "vitest";
import { appUrlError, prodSupabaseError } from "../scripts/lib/schedule";

describe("appUrlError", () => {
  it.each(["https://tally.example.com", "https://a-b.example.co.in:8443", "https://x", "https://tally.example.com:65535"])("accepts %s", (u) => {
    expect(appUrlError(u)).toBeNull();
    expect(appUrlError(u, true)).toBeNull();
  });
  it.each(["http://localhost:3000", "http://127.0.0.1", "http://localhost"])("accepts local %s only without --prod", (u) => {
    expect(appUrlError(u)).toBeNull();
    expect(appUrlError(u, true)).not.toBeNull();
  });
  it.each([
    "", "http://tally.example.com", "https://tally.example.com/", "https://tally.example.com/app", "https://..", "https://-",
    "https://-a.example.com", "https://a-.example.com", "https://a..b", "https://a.example.com:0", "https://a.example.com:65536",
    "https://a.example.com:99999", "https://a.example.com:", "https://a.example.com?x=1", "https://a b.com", "https://localhost:0",
  ])("rejects %j", (u) => {
    expect(appUrlError(u)).not.toBeNull();
    expect(appUrlError(u, true)).not.toBeNull();
  });
});

describe("prodSupabaseError", () => {
  it("requires https and a key", () => {
    expect(prodSupabaseError("https://abc.supabase.co", "k")).toBeNull();
    expect(prodSupabaseError("http://abc.supabase.co", "k")).not.toBeNull();
    expect(prodSupabaseError("http://127.0.0.1:54321", "k")).not.toBeNull();
    expect(prodSupabaseError("nonsense", "k")).not.toBeNull();
    expect(prodSupabaseError("https://abc.supabase.co", "")).not.toBeNull();
  });
});
