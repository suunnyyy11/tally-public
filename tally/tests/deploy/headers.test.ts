import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

const WANT: Record<string, string> = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

describe("security headers", () => {
  it("apply to every route, including pages and API routes", async () => {
    const rules = await nextConfig.headers!();
    // "/:path*" matches "/", "/login" and "/api/health" alike.
    const all = rules.filter((r) => r.source === "/:path*");
    expect(all).toHaveLength(1);
    const got = Object.fromEntries(all[0].headers.map((h) => [h.key, h.value]));
    expect(got).toEqual(WANT);
  });
});

describe("vercel.json", () => {
  it("pins the Mumbai region", () => {
    expect(JSON.parse(readFileSync("vercel.json", "utf8")).regions).toEqual(["bom1"]);
  });
});

describe("middleware", () => {
  it("leaves /api/health public", () => {
    expect(readFileSync("src/middleware.ts", "utf8")).toMatch(/PUBLIC_PATHS = \[[^\]]*"\/api\/health"/);
  });
});
