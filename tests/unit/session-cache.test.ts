import { beforeEach, describe, expect, it } from "vitest";
import {
  clearAccountCache,
  formatUpdatedTime,
  getCachedAccountBills,
  getCachedReceiptState,
  getVerifiedAccount,
  onVerifiedAccountChange,
  setCachedAccountBills,
  setCachedReceiptState,
  setVerifiedAccount,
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

  it("isolates verifiedAccount and receiptCache across accounts and clears on expiry", () => {
    setVerifiedAccount({
      id: "acct-a",
      email: "a@example.test",
      name: "Account A",
      emailVerified: true,
      timezone: "Asia/Bangkok",
    });
    setCachedReceiptState("acct-a", {
      hasAddress: true,
      addressInfo: {
        address: "rcpt-a@example.local",
        active: true,
        verifiedSenderEmail: "a@example.test",
        emailVerified: true,
        ocrConsentAccepted: true,
        ocrConsentVersion: "v1",
        createdAt: "2026-12-17T00:00:00.000Z",
        rotatedAt: null,
        disabledAt: null,
      },
      hasDocuments: true,
      documents: [],
    });
    expect(getVerifiedAccount()?.id).toBe("acct-a");
    expect(getCachedReceiptState("acct-a")?.hasAddress).toBe(true);
    expect(getCachedReceiptState("acct-b")).toBeNull();

    // Switching verified account immediately purges prior account caches
    setVerifiedAccount({
      id: "acct-b",
      email: "b@example.test",
      name: "Account B",
      emailVerified: true,
      timezone: "UTC",
    });
    expect(getVerifiedAccount()?.id).toBe("acct-b");
    expect(getCachedReceiptState("acct-a")).toBeNull();

    clearAccountCache();
    expect(getVerifiedAccount()).toBeNull();
  });
});

describe("verified account changes (H1: shared lists wait for /me)", () => {
  const profile = (id: string) => ({
    id, email: `${id}@example.test`, name: id, emailVerified: true, timezone: "Asia/Bangkok", remindersEnabled: true,
  });

  it("tells subscribers when the account becomes known, switches or is cleared", () => {
    clearAccountCache();
    const seen: (string | null)[] = [];
    const stop = onVerifiedAccountChange(() => seen.push(getVerifiedAccount()?.id ?? null));
    setVerifiedAccount(profile("a"));
    setVerifiedAccount(profile("a"));
    setVerifiedAccount(profile("b"));
    clearAccountCache();
    clearAccountCache();
    stop();
    setVerifiedAccount(profile("c"));
    expect(seen).toEqual(["a", null, "b", null]);
    clearAccountCache();
  });
});
