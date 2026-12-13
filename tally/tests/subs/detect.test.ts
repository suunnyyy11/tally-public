import { describe, expect, it } from "vitest";
import {
  detectSubscriptions,
  merchantKey,
  overlapGroups,
  yearlyTotal,
  type Hint,
} from "../../src/lib/subs/detect";
import type { Tx } from "../../src/lib/money/types";

let n = 0;
function tx(date: string, merchant: string, rupees: number, over: Partial<Tx> = {}): Tx {
  const paise = Math.round(rupees * 100);
  return {
    id: `t${n++}`, date, amountPaise: paise, countedPaise: paise, kind: "spend", status: "active",
    merchant, categoryId: "c", source: "email", needsCheck: false, note: null, ...over,
  };
}

describe("merchantKey", () => {
  it("lowercases, trims and strips punctuation", () => {
    expect(merchantKey("  Net-Flix!  ")).toBe("netflix");
  });
  it("strips company suffixes and domains", () => {
    expect(merchantKey("Netflix India Pvt. Ltd.")).toBe("netflix");
    expect(merchantKey("NETFLIX.COM")).toBe("netflix");
    expect(merchantKey("Spotify India")).toBe("spotify");
    expect(merchantKey("www.hotstar.com")).toBe("hotstar");
  });
  it("drops a ' - ' description and treats * as punctuation", () => {
    expect(merchantKey("Zee5 - Monthly")).toBe("zee5");
    expect(merchantKey("YouTube*Premium")).toBe("youtubepremium");
  });
  it("never returns an empty key for a non-empty name", () => {
    expect(merchantKey("India")).toBe("india");
  });
});

const TODAY = "2026-12-10";

describe("detectSubscriptions", () => {
  it("finds a monthly sub and rolls the next renewal past today", () => {
    const r = detectSubscriptions(
      [tx("2026-09-05", "Netflix", 649), tx("2026-10-05", "Netflix", 649), tx("2026-11-05", "Netflix", 649)],
      [], TODAY,
    );
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      merchantKey: "netflix", name: "Netflix", amountPaise: 64900, cycle: "monthly",
      lastChargedOn: "2026-11-05", nextRenewal: "2027-01-05", previousAmountPaise: null, trialEndsOn: null,
    });
  });

  it("next renewal is the following month when it is still ahead", () => {
    const r = detectSubscriptions(
      [tx("2026-10-05", "Netflix", 649), tx("2026-11-05", "Netflix", 649)], [], "2026-11-20",
    );
    expect(r[0].nextRenewal).toBe("2026-12-05");
  });

  it("ignores a single charge", () => {
    expect(detectSubscriptions([tx("2026-11-05", "Netflix", 649)], [], TODAY)).toEqual([]);
  });

  it("ignores charges 20 days apart", () => {
    expect(
      detectSubscriptions([tx("2026-10-05", "Gym", 999), tx("2026-10-25", "Gym", 999)], [], TODAY),
    ).toEqual([]);
  });

  it("treats a price change as the same subscription with the latest amount", () => {
    const r = detectSubscriptions(
      [tx("2026-09-05", "Netflix", 199), tx("2026-10-05", "Netflix", 199), tx("2026-11-05", "Netflix", 249)],
      [], TODAY,
    );
    expect(r).toHaveLength(1);
    expect(r[0].amountPaise).toBe(24900);
    expect(r[0].previousAmountPaise).toBe(19900);
  });

  it("does not flag a price rise when the price fell or stayed", () => {
    const r = detectSubscriptions(
      [tx("2026-09-05", "X", 300), tx("2026-10-05", "X", 300), tx("2026-11-05", "X", 250)], [], TODAY,
    );
    expect(r[0].previousAmountPaise).toBeNull();
  });

  it("tolerates small drift within 10%", () => {
    const r = detectSubscriptions(
      [tx("2026-10-05", "Jio", 600), tx("2026-11-05", "Jio", 630)], [], TODAY,
    );
    expect(r).toHaveLength(1);
  });

  it("does not group amounts more than 10% apart without an established price", () => {
    expect(
      detectSubscriptions([tx("2026-10-05", "Shop", 649), tx("2026-11-05", "Shop", 800)], [], TODAY),
    ).toEqual([]);
  });

  it("finds a yearly sub", () => {
    const r = detectSubscriptions(
      [tx("2025-01-12", "Amazon Prime", 1499), tx("2026-01-10", "Amazon Prime", 1499)], [], TODAY,
    );
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ cycle: "yearly", lastChargedOn: "2026-01-10", nextRenewal: "2027-01-10" });
  });

  it("clamps a 31st to the end of the next month", () => {
    const r = detectSubscriptions(
      [tx("2025-12-31", "Cloud", 100), tx("2026-01-31", "Cloud", 100)], [], "2026-02-01",
    );
    expect(r[0].nextRenewal).toBe("2026-02-28");
    const leap = detectSubscriptions(
      [tx("2023-12-31", "Cloud", 100), tx("2024-01-31", "Cloud", 100)], [], "2024-02-01",
    );
    expect(leap[0].nextRenewal).toBe("2024-02-29");
  });

  it("groups by normalised merchant name", () => {
    const r = detectSubscriptions(
      [tx("2026-10-05", "NETFLIX.COM", 649), tx("2026-11-05", "Netflix India Pvt Ltd", 649)], [], TODAY,
    );
    expect(r).toHaveLength(1);
    expect(r[0].name).toBe("Netflix India Pvt Ltd");
  });

  it("only counts active spends with counted money", () => {
    const r = detectSubscriptions(
      [
        tx("2026-09-05", "Netflix", 649, { kind: "income" }),
        tx("2026-10-05", "Netflix", 649, { status: "refunded" }),
        tx("2026-11-05", "Netflix", 649, { countedPaise: 0 }),
      ],
      [], TODAY,
    );
    expect(r).toEqual([]);
  });

  it("drops a lapsed subscription", () => {
    expect(
      detectSubscriptions([tx("2026-01-05", "Old", 99), tx("2026-02-05", "Old", 99)], [], TODAY),
    ).toEqual([]);
  });

  it("ignores a duplicate charge a day or two after the real one", () => {
    const r = detectSubscriptions(
      [tx("2026-09-05", "Netflix", 649), tx("2026-10-05", "Netflix", 649), tx("2026-10-06", "Netflix", 649), tx("2026-11-05", "Netflix", 649)],
      [], TODAY,
    );
    expect(r).toHaveLength(1);
    expect(r[0].lastChargedOn).toBe("2026-11-05");
  });

  it("does not treat weekly purchases as a subscription", () => {
    const days = ["2026-10-01", "2026-10-08", "2026-10-15", "2026-10-22", "2026-10-29", "2026-11-05"];
    expect(detectSubscriptions(days.map((d) => tx(d, "Cafe", 120)), [], TODAY)).toEqual([]);
  });

  it("is deterministic and does not mutate its input", () => {
    const txs = [tx("2026-11-05", "Netflix", 649), tx("2026-10-05", "Netflix", 649)];
    const copy = JSON.stringify(txs);
    const a = detectSubscriptions(txs, [], TODAY);
    expect(JSON.stringify(txs)).toBe(copy);
    expect(detectSubscriptions([...txs].reverse(), [], TODAY)).toEqual(a);
  });

  describe("ordinary repeat purchases", () => {
    it("two orders whose days of month agree (3rd and 2nd, 30 days apart) are a sub", () => {
      const r = detectSubscriptions([tx("2026-10-03", "Swiggy", 300), tx("2026-11-02", "Swiggy", 310)], [], TODAY);
      expect(r).toHaveLength(1);
    });

    it("two orders whose days of month differ by more than 3 are not a sub", () => {
      // 3 Oct and 7 Nov: 35 days apart, but the 3rd and the 7th do not agree.
      expect(
        detectSubscriptions([tx("2026-10-03", "Swiggy", 300), tx("2026-11-07", "Swiggy", 310)], [], TODAY),
      ).toEqual([]);
    });

    it("a month-end clamp counts as agreeing (31st and 28th / 30th)", () => {
      expect(
        detectSubscriptions([tx("2026-01-31", "Cloud", 100), tx("2026-02-28", "Cloud", 100)], [], "2026-03-01"),
      ).toHaveLength(1);
      expect(
        detectSubscriptions([tx("2026-03-31", "Cloud", 100), tx("2026-04-30", "Cloud", 100)], [], "2026-05-01"),
      ).toHaveLength(1);
    });

    it("three or more charges keep the plain rules even when days wander", () => {
      const r = detectSubscriptions(
        [tx("2026-09-01", "Gym", 500), tx("2026-10-05", "Gym", 500), tx("2026-11-08", "Gym", 500)], [], TODAY,
      );
      expect(r).toHaveLength(1);
    });

    it("a jump of more than 2x is not a price change: 300, 310, 900 stays at 310", () => {
      const r = detectSubscriptions(
        [tx("2026-09-05", "Swiggy", 300), tx("2026-10-05", "Swiggy", 310), tx("2026-11-05", "Swiggy", 900)], [], "2026-11-20",
      );
      expect(r).toHaveLength(1);
      expect(r[0].amountPaise).toBe(31000);
      expect(r[0].lastChargedOn).toBe("2026-10-05");
    });

    it("a price change on a different day of the month does not join the chain", () => {
      const r = detectSubscriptions(
        [tx("2026-09-05", "Netflix", 649), tx("2026-10-05", "Netflix", 649), tx("2026-11-09", "Netflix", 799)], [], "2026-11-20",
      );
      expect(r).toHaveLength(1);
      expect(r[0].amountPaise).toBe(64900);
    });

    it("649, 649, then 799 on the same day of the month is a price rise", () => {
      const r = detectSubscriptions(
        [tx("2026-09-05", "Netflix", 649), tx("2026-10-05", "Netflix", 649), tx("2026-11-05", "Netflix", 799)], [], TODAY,
      );
      expect(r[0].amountPaise).toBe(79900);
      expect(r[0].previousAmountPaise).toBe(64900);
    });
  });

  describe("day of month is circular", () => {
    it("30 Jan to 1 Mar agrees", () => {
      expect(detectSubscriptions([tx("2026-01-30", "Cloud", 100), tx("2026-03-01", "Cloud", 100)], [], "2026-03-10")).toHaveLength(1);
    });
    it("31 Oct to 1 Dec agrees", () => {
      expect(detectSubscriptions([tx("2026-10-31", "Cloud", 100), tx("2026-12-01", "Cloud", 100)], [], "2026-12-10")).toHaveLength(1);
    });
    it("still rejects days that are far apart", () => {
      expect(detectSubscriptions([tx("2026-10-20", "Cloud", 100), tx("2026-11-25", "Cloud", 100)], [], "2026-12-01")).toEqual([]);
    });
  });

  describe("skipped cycles", () => {
    it("tolerates one missed month when the amount matches", () => {
      const r = detectSubscriptions(
        [tx("2026-08-05", "Netflix", 649), tx("2026-09-05", "Netflix", 649), tx("2026-11-05", "Netflix", 649)], [], TODAY,
      );
      expect(r).toHaveLength(1);
      expect(r[0]).toMatchObject({ cycle: "monthly", lastChargedOn: "2026-11-05", nextRenewal: "2027-01-05" });
    });

    it("tolerates one missed year", () => {
      const r = detectSubscriptions(
        [tx("2023-03-10", "Prime", 1499), tx("2024-03-10", "Prime", 1499), tx("2026-03-10", "Prime", 1499)], [], "2026-04-01",
      );
      expect(r).toHaveLength(1);
      expect(r[0].cycle).toBe("yearly");
    });

    it("does not bridge a missed cycle after only one charge", () => {
      expect(
        detectSubscriptions([tx("2026-09-05", "Cafe", 649), tx("2026-11-05", "Cafe", 649)], [], TODAY),
      ).toEqual([]);
    });

    it("does not bridge a missed cycle when the amount changed", () => {
      expect(
        detectSubscriptions([tx("2026-09-05", "Netflix", 649), tx("2026-11-05", "Netflix", 799)], [], TODAY),
      ).toEqual([]);
    });
  });

  describe("hints", () => {
    const hint = (over: Partial<Hint>): Hint => ({
      merchantKey: "x", merchant: "Notion", amountPaise: 80000, cycle: "none", nextRenewal: null, trialEnds: null, ...over,
    });

    it("a trial hint with no charges creates a sub that renews when the trial ends", () => {
      const r = detectSubscriptions([], [hint({ merchant: "Notion", trialEnds: "2026-12-20" })], TODAY);
      expect(r).toHaveLength(1);
      expect(r[0]).toMatchObject({
        merchantKey: "notion", amountPaise: 80000, cycle: "monthly", trialEndsOn: "2026-12-20",
        nextRenewal: "2026-12-20", lastChargedOn: null,
      });
    });

    it("an expired trial hint on its own is ignored", () => {
      expect(detectSubscriptions([], [hint({ trialEnds: "2026-12-01" })], TODAY)).toEqual([]);
    });

    it("annotates an existing sub with the trial end date", () => {
      const r = detectSubscriptions(
        [tx("2026-10-05", "Notion", 800), tx("2026-11-05", "Notion", 800)],
        [hint({ trialEnds: "2026-12-30" })], TODAY,
      );
      expect(r).toHaveLength(1);
      expect(r[0].trialEndsOn).toBe("2026-12-30");
    });

    it("a hint with a cycle plus one charge counts as a subscription", () => {
      const r = detectSubscriptions(
        [tx("2026-11-12", "Notion", 800)], [hint({ cycle: "monthly", amountPaise: 80000, nextRenewal: "2026-12-12" })], TODAY,
      );
      expect(r).toHaveLength(1);
      expect(r[0]).toMatchObject({ cycle: "monthly", amountPaise: 80000, lastChargedOn: "2026-11-12", nextRenewal: "2026-12-12" });
    });

    it("a trial hint still creates a sub when the merchant has only an orphan charge", () => {
      const r = detectSubscriptions(
        [tx("2026-06-02", "Notion", 800)], [hint({ trialEnds: "2026-12-20" })], TODAY,
      );
      expect(r).toHaveLength(1);
      expect(r[0]).toMatchObject({ merchantKey: "notion", trialEndsOn: "2026-12-20", lastChargedOn: null });
    });

    it("a hint lifts the day-of-month check on a two-charge chain", () => {
      const txs = [tx("2026-10-03", "Notion", 800), tx("2026-11-07", "Notion", 800)];
      expect(detectSubscriptions(txs, [], TODAY)).toEqual([]);
      expect(detectSubscriptions(txs, [hint({ cycle: "monthly" })], TODAY)).toHaveLength(1);
    });

    it("a hint with a cycle but no charge and no trial is not enough", () => {
      expect(detectSubscriptions([], [hint({ cycle: "monthly", nextRenewal: "2026-12-12" })], TODAY)).toEqual([]);
    });
  });
});

describe("yearlyTotal", () => {
  it("is monthly x 12 plus yearly, in paise, excluding dismissed", () => {
    const subs = [
      { merchantKey: "netflix", amountPaise: 64900, cycle: "monthly" as const },
      { merchantKey: "prime", amountPaise: 149900, cycle: "yearly" as const },
      { merchantKey: "gone", amountPaise: 99900, cycle: "monthly" as const, status: "dismissed" as const },
    ];
    expect(yearlyTotal(subs)).toBe(928700);
  });
  it("is 0 for none", () => expect(yearlyTotal([])).toBe(0));
});

describe("overlapGroups", () => {
  const s = (merchantKey: string, status?: "detected" | "confirmed" | "dismissed") =>
    ({ merchantKey, amountPaise: 100, cycle: "monthly" as const, status });
  it("groups two video services", () => {
    expect(overlapGroups([s("netflix"), s("hotstar"), s("zerodha")])).toEqual([["netflix", "hotstar"]]);
  });
  it("matches by key prefix and counts alternates as one service", () => {
    expect(overlapGroups([s("primevideo"), s("amazonprime")])).toEqual([]);
    expect(overlapGroups([s("amazonprimevideo"), s("sonyliv")])).toEqual([["amazonprimevideo", "sonyliv"]]);
  });
  it("ignores dismissed subs and singletons", () => {
    expect(overlapGroups([s("netflix"), s("hotstar", "dismissed")])).toEqual([]);
    expect(overlapGroups([s("spotify")])).toEqual([]);
  });
  it("reports music and video independently", () => {
    const g = overlapGroups([s("netflix"), s("zee5"), s("spotify"), s("youtubepremium")]);
    expect(g).toEqual([["netflix", "zee5"], ["spotify", "youtubepremium"]]);
  });
});
