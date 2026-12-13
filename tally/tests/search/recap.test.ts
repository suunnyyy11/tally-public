import { describe, expect, it } from "vitest";
import { normalizeRecapData, toRecap } from "../../src/lib/data/recaps";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { RecapCard } from "../../src/components/RecapCard";

const row = (data: unknown) => ({ id: "i", period: "week", period_start: "2026-12-07", period_end: "2026-12-13", data, wording: "w", created_at: "2026-12-14T00:00:00Z" });

describe("recap data normalisation", () => {
  it("survives {}, null, junk entries and null standout", () => {
    for (const data of [{}, null, "x", { top: [{}], standout: null }, { top: "no", renewed: [null, { name: 5 }, { name: "A", paise: NaN }], totalPaise: "7", usualPaise: Infinity }]) {
      const r = toRecap(row(data));
      expect(r.data.totalPaise).toBe(0);
      expect(r.data.usualPaise).toBeNull();
      expect(r.data.top).toEqual([]);
      expect(r.data.renewed).toEqual([]);
      const html = renderToStaticMarkup(createElement(RecapCard, { recap: r }));
      expect(html).not.toMatch(/NaN|Infinity|undefined|null/);
    }
  });
  it("keeps good entries and filters bad ones", () => {
    const d = normalizeRecapData({ totalPaise: 5000, usualPaise: 10000, top: [{ categoryId: "c", name: "Food", paise: 100 }, { name: "x" }], renewed: [{ name: "N", paise: 200 }, { paise: 1 }], standout: { kind: "quiet", text: "hi" } });
    expect(d.top).toHaveLength(1);
    expect(d.renewed).toEqual([{ name: "N", paise: 200 }]);
    expect(d.standout?.text).toBe("hi");
    expect(d.totalPaise).toBe(5000);
    expect(d.usualPaise).toBe(10000);
  });
});
