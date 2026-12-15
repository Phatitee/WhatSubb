import { describe, expect, it } from "vitest";
import { getNextDueDate } from "../../lib/cycles";
import { accountBill, type ApiSubscriptionRow } from "../../lib/tracker-api";

const legacyRow: ApiSubscriptionRow = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Legacy trial",
  amountInMinorUnits: 34900,
  currency: "THB",
  cycle: "monthly",
  nextBillingDate: "2026-12-10",
  nextBillingDateSource: "user-confirmed",
  trialEndDate: "2026-12-20",
  version: 1,
};

describe("accountBill", () => {
  it("loads a row saved before the trial ordering rule whose trial ends after its billing date", () => {
    const bill = accountBill(legacyRow);
    expect(bill).toMatchObject({
      nextBillingDate: "2026-12-10",
      trialEndDate: "2026-12-20",
      version: 1,
    });
    expect(getNextDueDate(bill, "2026-12-15")).toBeNull();
  });

  it("still rejects a row with an impossible trial end date", () => {
    expect(() => accountBill({ ...legacyRow, trialEndDate: "2027-02-29" })).toThrow(
      "Invalid subscription",
    );
  });
});
