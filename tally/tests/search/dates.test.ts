import { describe, expect, it } from "vitest";
import { describeRange, parseSearch } from "../../src/lib/data/search";

const TODAY = "2026-12-10"; // Thursday
const p = (q: string, extra: Record<string, string> = {}, today = TODAY) => parseSearch({ q, ...extra }, { today });

describe("O2: date words", () => {
  it("month names and abbreviations: the most recent such month not in the future", () => {
    expect(p("dec")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(p("December")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(p("DEC 2025")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(p("nov")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(p("feb")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(p("sept")).toEqual({ from: "2026-09-01", to: "2026-09-30" });
    expect(p("dec", {}, "2026-03-05")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(p("may")).toEqual({ from: "2026-05-01", to: "2026-05-31" });
  });
  it("day and month, either order, with or without a year", () => {
    expect(p("12 dec 2025")).toEqual({ from: "2025-12-12", to: "2025-12-12" });
    expect(p("dec 12 2025")).toEqual({ from: "2025-12-12", to: "2025-12-12" });
    expect(p("5 dec")).toEqual({ from: "2026-12-05", to: "2026-12-05" });
    expect(p("dec 5")).toEqual({ from: "2026-12-05", to: "2026-12-05" });
    expect(p("12 dec")).toEqual({ from: "2025-12-12", to: "2025-12-12" }); // 12 Dec 2026 is still in the future
  });
  it("relative words, IST and Monday-Sunday weeks", () => {
    expect(p("today")).toEqual({ from: "2026-12-10", to: "2026-12-10" });
    expect(p("Yesterday")).toEqual({ from: "2026-12-09", to: "2026-12-09" });
    expect(p("this week")).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(p("last week")).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(p("this month")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(p("last month")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(p("last 7 days")).toEqual({ from: "2026-12-04", to: "2026-12-10" });
    expect(p("last 1 day")).toEqual({ from: "2026-12-10", to: "2026-12-10" });
    expect(p("last month", {}, "2026-01-15")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
  });
  it("mixes with a merchant; the date words leave the text", () => {
    expect(p("swiggy dec")).toEqual({ text: "swiggy", from: "2026-12-01", to: "2026-12-31" });
    expect(p("zomato last week")).toEqual({ text: "zomato", from: "2026-11-30", to: "2026-12-06" });
    expect(p("dec swiggy")).toEqual({ text: "swiggy", from: "2026-12-01", to: "2026-12-31" });
  });
  it("only standalone tokens count", () => {
    expect(p("decathlon")).toEqual({ text: "decathlon" });
    expect(p("Mayur Cafe")).toEqual({ text: "Mayur Cafe" });
    expect(p("todays special")).toEqual({ text: "todays special" });
    expect(p("last")).toEqual({ text: "last" });
    expect(p("31 feb 2026")).toEqual({ text: "31 feb 2026" }); // an impossible date stays plain text
    expect(p("31 feb")).toEqual({ text: "31 feb" });
  });
  it("explicit from/to fields win over words", () => {
    expect(p("swiggy dec", { from: "2026-11-01", to: "2026-11-05" })).toEqual({ text: "swiggy", from: "2026-11-01", to: "2026-11-05" });
    expect(p("dec", { from: "2026-11-01" })).toEqual({ from: "2026-11-01" });
  });
  it("describes the range in effect", () => {
    expect(describeRange(p("dec"))).toBe("Showing 1–31 Dec 2026");
    expect(describeRange(p("today"))).toBe("Showing 10 Dec 2026");
    expect(describeRange({ from: "2026-11-01" })).toBe("Showing from 1 Nov 2026");
    expect(describeRange({ to: "2026-11-01" })).toBe("Showing up to 1 Nov 2026");
    expect(describeRange({ text: "x" })).toBeNull();
  });
});

describe("O3: a bare number matches amount or merchant", () => {
  it("bare numbers and a leading number with words", () => {
    expect(p("99")).toEqual({ amountPaise: 9900, text: "99", either: true });
    expect(p("99 store")).toEqual({ amountPaise: 9900, text: "99 store", either: true });
  });
  it("a-b with two numbers is a range and also merchant text", () => {
    expect(p("7-11")).toEqual({ minPaise: 700, maxPaise: 1100, text: "7-11", either: true });
  });
  it("comparisons stay amount-only", () => {
    expect(p(">1000")).toEqual({ minPaise: 100001 });
    expect(p("<= ₹500")).toEqual({ maxPaise: 50000 });
  });
});

describe("Round 3: month words in a phrase, and quotes", () => {
  it("a bare month counts only as the first or last word (or the whole query)", () => {
    expect(p("swiggy dec")).toEqual({ text: "swiggy", from: "2026-12-01", to: "2026-12-31" });
    expect(p("dec swiggy")).toEqual({ text: "swiggy", from: "2026-12-01", to: "2026-12-31" });
    expect(p("big may sale")).toEqual({ text: "big may sale" });
    expect(p("big 12 dec sale")).toEqual({ text: "big sale", from: "2025-12-12", to: "2025-12-12" });
  });
  it("quotes force plain text", () => {
    expect(p('"March Bakery"')).toEqual({ text: "March Bakery" });
    expect(p('"Jan Aushadhi" dec')).toEqual({ text: "Jan Aushadhi", from: "2026-12-01", to: "2026-12-31" });
    expect(p('"99"')).toEqual({ text: "99" });
    expect(p('"7-11" last week')).toEqual({ text: "7-11", from: "2026-11-30", to: "2026-12-06" });
  });
});
