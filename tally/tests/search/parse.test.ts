import { describe, expect, it } from "vitest";
import { hasFilter, likePattern, parseSearch, SEARCH_MAX_LEN } from "../../src/lib/data/search";
import { safeFrom } from "../../src/lib/nav";
import { formatDateRange } from "../../src/lib/money/dates";

const UUID = "0b9c5a3e-1d2f-4a6b-8c7d-9e0f1a2b3c4d";

describe("parseSearch amounts", () => {
  it('reads "₹1,299" as 129900 paise', () => {
    // O3: a bare number is an amount OR merchant text ("99 Store").
    expect(parseSearch({ q: "₹1,299" })).toEqual({ amountPaise: 129900, text: "₹1,299", either: true });
  });
  it("reads plain and decimal amounts", () => {
    expect(parseSearch({ q: "649" })).toEqual({ amountPaise: 64900, text: "649", either: true });
    expect(parseSearch({ q: " ₹ 49.5 " })).toEqual({ amountPaise: 4950, text: "₹ 49.5", either: true });
    expect(parseSearch({ q: "₹1,200" })).toEqual({ amountPaise: 120000, text: "₹1,200", either: true });
  });
  it("reads ranges and comparisons", () => {
    expect(parseSearch({ q: "200-500" })).toEqual({ minPaise: 20000, maxPaise: 50000, text: "200-500", either: true });
    expect(parseSearch({ q: "₹500 – ₹200" })).toEqual({ minPaise: 20000, maxPaise: 50000, text: "₹500 – ₹200", either: true });
    expect(parseSearch({ q: ">1000" })).toEqual({ minPaise: 100001 });
    expect(parseSearch({ q: ">=1,000" })).toEqual({ minPaise: 100000 });
    expect(parseSearch({ q: "<500" })).toEqual({ maxPaise: 49999 });
    expect(parseSearch({ q: "<= ₹500" })).toEqual({ maxPaise: 50000 });
  });
  it("keeps zero, huge and malformed numbers as text", () => {
    expect(parseSearch({ q: "0" })).toEqual({ text: "0" });
    expect(parseSearch({ q: "99999999999" })).toEqual({ text: "99999999999" });
    expect(parseSearch({ q: ">abc" })).toEqual({ text: ">abc" });
    expect(parseSearch({ q: "1-2-3" })).toEqual({ text: "1-2-3" });
  });
});

describe("parseSearch text", () => {
  it("treats a merchant as text, keeping inner spaces", () => {
    expect(parseSearch({ q: "swi" })).toEqual({ text: "swi" });
    expect(parseSearch({ q: "  Big   Basket  " })).toEqual({ text: "Big Basket" });
  });
  it("reads date words out of the text (O2; full coverage in dates.test.ts)", () => {
    const today = "2026-12-10";
    expect(parseSearch({ q: "dec" }, { today })).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(parseSearch({ q: "last week" }, { today })).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(parseSearch({ q: "decathlon" }, { today })).toEqual({ text: "decathlon" });
  });
  it("gives an empty filter for empty, whitespace, control-only and missing input", () => {
    expect(parseSearch({})).toEqual({});
    expect(parseSearch({ q: "" })).toEqual({});
    expect(parseSearch({ q: "   \t\n " })).toEqual({});
    expect(parseSearch({ q: "\u0000\u0007" })).toEqual({});
    expect(hasFilter(parseSearch({ q: "  " }))).toBe(false);
  });
  it("keeps emoji whole and caps the length by characters", () => {
    expect(parseSearch({ q: "🍕 pizza" })).toEqual({ text: "🍕 pizza" });
    const long = parseSearch({ q: "🍕".repeat(500) }).text!;
    expect([...long]).toHaveLength(SEARCH_MAX_LEN);
    expect([...long].every((c) => c === "🍕")).toBe(true);
    expect([...parseSearch({ q: "a".repeat(1000) }).text!]).toHaveLength(SEARCH_MAX_LEN);
  });
  it("passes PostgREST and SQL metacharacters through as plain text", () => {
    for (const q of ["a,b)", "%", "*", "x'; drop table transactions;--", "(a),or(id.eq.1)", "a.b.c", "\\"]) {
      expect(parseSearch({ q })).toEqual({ text: q });
    }
  });
  it("takes the first value when a parameter is repeated, and ignores non-strings", () => {
    expect(parseSearch({ q: ["tea", "coffee"] as unknown as string })).toEqual({ text: "tea" });
    expect(parseSearch({ q: 5 as unknown as string })).toEqual({});
  });
});

describe("parseSearch category and dates", () => {
  it("keeps a UUID category, drops anything else", () => {
    expect(parseSearch({ category: UUID })).toEqual({ categoryId: UUID });
    expect(parseSearch({ category: "x,id.eq.1" })).toEqual({});
    expect(parseSearch({ category: "" })).toEqual({});
  });
  it("keeps real dates, drops invalid ones, orders a reversed range", () => {
    expect(parseSearch({ from: "2026-12-07", to: "2026-12-13" })).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(parseSearch({ from: "2026-02-30", to: "tomorrow" })).toEqual({});
    expect(parseSearch({ from: "2026-12-13", to: "2026-12-07" })).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(parseSearch({ from: "2026-12-07" })).toEqual({ from: "2026-12-07" });
  });
  it("combines everything", () => {
    expect(parseSearch({ q: "zomato", category: UUID, from: "2026-12-01", to: "2026-12-31" })).toEqual({
      text: "zomato", categoryId: UUID, from: "2026-12-01", to: "2026-12-31",
    });
  });
});

describe("likePattern", () => {
  it("escapes LIKE wildcards and backslash, and turns * into a one-character wildcard", () => {
    expect(likePattern("50%")).toBe("%50\\%%");
    expect(likePattern("a_b")).toBe("%a\\_b%");
    expect(likePattern("a\\b")).toBe("%a\\\\b%");
    expect(likePattern("Swiggy*BLR")).toBe("%Swiggy_BLR%");
  });
});

describe("formatDateRange", () => {
  it("formats within a month, across months and across years", () => {
    expect(formatDateRange("2026-12-07", "2026-12-13")).toBe("7–13 Dec 2026");
    expect(formatDateRange("2026-11-30", "2026-12-06")).toBe("30 Nov – 6 Dec 2026");
    expect(formatDateRange("2026-12-29", "2027-01-04")).toBe("29 Dec 2026 – 4 Jan 2027");
    expect(formatDateRange("2026-11-01", "2026-11-30")).toBe("1–30 Nov 2026");
    expect(formatDateRange("2026-12-07", "2026-12-07")).toBe("7 Dec 2026");
  });
});

describe("parseSearch invalid dates", () => {
  it("rejects years outside 1900-2100 and reports ignored dates", () => {
    expect(parseSearch({ from: "0000-01-01" })).toEqual({});
    expect(parseSearch({ from: "1899-12-31", to: "2101-01-01" })).toEqual({});
    expect(parseSearch({ from: "1900-01-01", to: "2100-12-31" })).toEqual({ from: "1900-01-01", to: "2100-12-31" });
    expect(parseSearch({ from: "0000-01-01" }, { ignored: true }).ignoredDate).toBe(true);
    expect(parseSearch({ from: "", to: "" }, { ignored: true }).ignoredDate).toBe(false);
    expect(parseSearch({ from: "2026-12-01" }, { ignored: true }).ignoredDate).toBe(false);
    expect(parseSearch({ to: "nope" }, { ignored: true }).ignoredDate).toBe(true);
  });
});

describe("safeFrom", () => {
  it("accepts only same-origin paths", () => {
    expect(safeFrom("/history?q=a")).toBe("/history?q=a");
    expect(safeFrom("/history?q=swiggy&from=2026-12-01")).toBe("/history?q=swiggy&from=2026-12-01");
    expect(safeFrom("/")).toBe("/");
    for (const bad of ["//evil.com", "https://x", "/\\evil.com", "/a b", "javascript:alert(1)", "", "history", "/x\n/y", "/<script>"]) {
      expect(safeFrom(bad)).toBeNull();
    }
    expect(safeFrom(undefined)).toBeNull();
    expect(safeFrom(["/a", "/b"] as unknown as string)).toBeNull();
    expect(safeFrom("/" + "a".repeat(1600))).toBeNull();
    for (const bad of ["/..//evil", "/.//evil", "/./x", "/../x", "/a/../b", "/a//b", "/history//x?q=1", "/a/."]) {
      expect(safeFrom(bad)).toBeNull();
    }
    expect(safeFrom("/history?q=a*b")).toBe("/history?q=a*b");
    expect(safeFrom("/history?q=a//b")).toBe("/history?q=a//b");
    expect(safeFrom("/history/x.y?q=..")).toBe("/history/x.y?q=..");
    const q = encodeURIComponent("🍕".repeat(100));
    const long = `/history?q=${q}&from=2026-12-01&to=2026-12-31`;
    expect(long.length).toBeGreaterThan(1200);
    expect(safeFrom(long)).toBe(long);
  });
});
