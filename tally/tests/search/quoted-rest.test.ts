import { describe, expect, it } from "vitest";
import { hasFilter, parseSearch } from "../../src/lib/data/search";

const p = (q: string) => parseSearch({ q }, { today: "2026-12-10" });

describe("M8: a quoted phrase is a merchant filter; the rest parses as usual", () => {
  it('"Jan Aushadhi" 99 -> merchant phrase AND (amount 99 or merchant contains 99)', () => {
    expect(p('"Jan Aushadhi" 99')).toEqual({ phrase: "Jan Aushadhi", text: "99", amountPaise: 9900, either: true });
    expect(p('99 "Jan Aushadhi"')).toEqual({ phrase: "Jan Aushadhi", text: "99", amountPaise: 9900, either: true });
  });
  it('"Jan Aushadhi" >100 -> phrase AND amount comparison', () => {
    expect(p('"Jan Aushadhi" >100')).toEqual({ phrase: "Jan Aushadhi", minPaise: 10001 });
  });
  it("plain words after the phrase are a second merchant filter", () => {
    expect(p('"Jan Aushadhi" kendra')).toEqual({ phrase: "Jan Aushadhi", text: "kendra" });
    expect(hasFilter(p('"Jan Aushadhi" kendra'))).toBe(true);
  });
  it("a phrase alone, or with only dates, is unchanged", () => {
    expect(p('"March Bakery"')).toEqual({ text: "March Bakery" });
    expect(p('"Jan Aushadhi" dec')).toEqual({ text: "Jan Aushadhi", from: "2026-12-01", to: "2026-12-31" });
  });
});
