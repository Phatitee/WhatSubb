import { beforeEach, describe, expect, it } from "vitest";
import {
  clearAccountCache,
  formatUpdatedTime,
  getCachedAccountBills,
  setCachedAccountBills,
} from "../../lib/session-cache";
import type { TrackerBill } from "../../lib/tracker-api";

const SAMPLE_BILL: TrackerBill = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Netflix",
  amountInMinorUnits: 34900,
  currency: "THB",
  cycle: "monthly",
  category: "subscription",
  nextBillingDate: "2026-12-17",
  version: 1,
};

describe("session-cache account isolation (L02, L09)", () => {
  beforeEach(() => {
    clearAccountCache();
  });

  it("returns cached bills only for the matching authenticated account", () => {
    const saved = setCachedAccountBills("acct-a", [SAMPLE_BILL], 1_797_480_000_000);
    expect(saved.accountId).toBe("acct-a");

    const hit = getCachedAccountBills("acct-a");
    expect(hit).not.toBeNull();
    expect(hit?.bills).toHaveLength(1);
    expect(hit?.bills[0].name).toBe("Netflix");
  });

  it("immediately purges cached data when switching to a different account", () => {
    setCachedAccountBills("acct-a", [SAMPLE_BILL]);
    expect(getCachedAccountBills("acct-b")).toBeNull();
    // Switching back also yields null because the prior account cache was purged
    expect(getCachedAccountBills("acct-a")).toBeNull();
  });

  it("clears all cached data on session expiry or sign-out", () => {
    setCachedAccountBills("acct-a", [SAMPLE_BILL]);
    clearAccountCache();
    expect(getCachedAccountBills("acct-a")).toBeNull();
  });

  it("formats a last-updated timestamp as HH:MM", () => {
    const label = formatUpdatedTime(new Date(2026, 11, 17, 10, 5, 0).valueOf());
    expect(label).toMatch(/^\d{2}:\d{2}$/);
  });
});
