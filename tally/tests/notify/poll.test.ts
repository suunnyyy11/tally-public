import { describe, expect, it } from "vitest";
import { backoffMs, shouldToast, toastMessage, POLL_MS, MAX_BACKOFF_MS, safeInternalHref, isValidSince } from "../../src/lib/notify/poll";
import { formatWeekdayDayMon } from "../../src/lib/money/dates";

describe("poll helpers", () => {
  it("polls every 60 s and backs off to at most 5 minutes", () => {
    expect(POLL_MS).toBe(60_000);
    expect(backoffMs(0)).toBe(60_000);
    expect(backoffMs(1)).toBe(120_000);
    expect(backoffMs(2)).toBe(240_000);
    expect(backoffMs(3)).toBe(MAX_BACKOFF_MS);
    expect(backoffMs(30)).toBe(300_000);
  });

  it("toasts when at least one unread item is newer than the last seen one", () => {
    expect(shouldToast(1)).toBe(true);
    expect(shouldToast(4)).toBe(true);
    expect(shouldToast(0)).toBe(false);
  });

  it("shows one toast per poll with 'and N more'", () => {
    expect(toastMessage("Netflix renews tomorrow", 1)).toBe("Netflix renews tomorrow");
    expect(toastMessage("Netflix renews tomorrow", 3)).toBe("Netflix renews tomorrow and 2 more");
  });

  it("only internal paths are links", () => {
    expect(safeInternalHref("/subscriptions")).toBe("/subscriptions");
    expect(safeInternalHref("//evil.com")).toBeNull();
    expect(safeInternalHref("https://evil.com")).toBeNull();
    expect(safeInternalHref("javascript:alert(1)")).toBeNull();
    expect(safeInternalHref(null)).toBeNull();
  });

  it("formats a renewal date with its weekday", () => {
    expect(formatWeekdayDayMon("2026-12-12")).toBe("Sat 12 Dec");
    expect(formatWeekdayDayMon("2027-01-05")).toBe("Tue 5 Jan");
  });

  it("accepts only strict ISO-8601 timestamps for since", () => {
    expect(isValidSince("2026-12-01T12:00:00Z")).toBe(true);
    expect(isValidSince("2026-12-01T12:00:00.123456+00:00")).toBe(true);
    expect(isValidSince("2026-12-01 12:00:00.5-05:30")).toBe(true);
    for (const bad of ["", "1", "nonsense", "2026-12-01", "2026-13-01T00:00:00Z", "2026-12-01T12:00:00", "2026-12-01T12:00:00Z; drop", "12/01/2026"]) {
      expect(isValidSince(bad)).toBe(false);
    }
  });
});
