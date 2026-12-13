import { describe, expect, it } from "vitest";
import { syncLine } from "@/lib/sync-line";

const now = new Date("2026-12-10T18:30:00Z"); // 11 Dec 00:00 IST

describe("syncLine", () => {
  it("says not synced yet before the first sync", () => {
    expect(syncLine(null, now)).toBe("Not synced yet. The first sync starts within 15 minutes.");
  });

  it("shows the last sync time in IST when it is recent", () => {
    expect(syncLine("2026-12-10T18:15:00Z", now)).toBe("Last synced 10 Dec, 23:45 IST.");
  });

  it("says it is still catching up while the sync point is days old (the first 90-day read)", () => {
    expect(syncLine("2026-09-11T18:30:00Z", now)).toBe(
      "Reading your older emails: done up to 12 Sep so far. This carries on every 15 minutes by itself.",
    );
  });

  it("treats exactly two days old as catching up", () => {
    expect(syncLine("2026-12-08T18:30:00Z", now)).toMatch(/^Reading your older emails/);
  });
});
