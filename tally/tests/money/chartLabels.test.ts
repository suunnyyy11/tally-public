import { describe, expect, it } from "vitest";
import { youLabelPosition } from "@/lib/chartLabels";

const base = { plotRight: 500, textWidth: 90, minY: 12, maxY: 250 };

describe("youLabelPosition", () => {
  it("stays to the right of the dot mid-month", () => {
    expect(youLabelPosition({ ...base, dotX: 200, dotY: 150, avoidYs: [40] })).toEqual({ x: 210, y: 142, anchor: "start" });
  });
  it("flips left of the dot on the 31st so it stays out of the gutter", () => {
    const p = youLabelPosition({ ...base, dotX: 500, dotY: 150, avoidYs: [40] });
    expect(p.anchor).toBe("end");
    expect(p.x).toBe(490);
  });
  it("steps below the dot when spend is close to the budget line (day 31)", () => {
    const p = youLabelPosition({ ...base, dotX: 500, dotY: 52, avoidYs: [50, 90] });
    expect(p.anchor).toBe("end");
    expect(p.y).toBe(74);
  });
  it("clamps inside the plot", () => {
    expect(youLabelPosition({ ...base, dotX: 100, dotY: 5, avoidYs: [] }).y).toBe(12);
  });
});
