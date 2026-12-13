import { describe, expect, it } from "vitest";
import { cronUserBudgetMs, startGate } from "@/lib/ingest/pace";

describe("startGate", () => {
  it("spaces call starts at least minGapMs apart, even when called together", async () => {
    const t = 1000;
    const waits: number[] = [];
    const gate = startGate(1500, () => t, async (ms) => {
      waits.push(ms);
    });
    await Promise.all([gate(), gate(), gate()]);
    expect(waits).toEqual([1500, 3000]);
  });

  it("does not wait once the gap has already passed", async () => {
    let t = 0;
    const waits: number[] = [];
    const gate = startGate(1000, () => t, async (ms) => {
      waits.push(ms);
    });
    await gate();
    t = 5000;
    await gate();
    expect(waits).toEqual([]);
  });

  it("never waits with a zero gap", async () => {
    const waits: number[] = [];
    const gate = startGate(0, () => 0, async (ms) => {
      waits.push(ms);
    });
    await Promise.all([gate(), gate()]);
    expect(waits).toEqual([]);
  });
});

describe("cronUserBudgetMs", () => {
  it("gives a lone user nearly the whole run", () => {
    expect(cronUserBudgetMs(285_000, 60_000, 1)).toBe(225_000);
  });

  it("shares the time between the users still waiting", () => {
    expect(cronUserBudgetMs(285_000, 60_000, 3)).toBe(75_000);
  });

  it("never gives a user less than the floor while there is room for one", () => {
    expect(cronUserBudgetMs(285_000, 60_000, 50)).toBe(30_000);
  });
});
