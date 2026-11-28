import { describe, expect, it } from "vitest";
import {
  getUpcomingBills,
  isValidBill,
  monthlyTotalsByCurrency,
  type Bill,
} from "../../lib/bills";

const subscription: Bill = {
  id: "subscription",
  name: "Example",
  amountInMinorUnits: 120_000,
  currency: "THB",
  cycle: "annual",
  nextBillingDate: "",
};

describe("monthlyTotalsByCurrency", () => {
  it("averages the integer totals by currency without rounding each bill", () => {
    const bills: Bill[] = [
      { ...subscription, amountInMinorUnits: 5 },
      { ...subscription, id: "second", amountInMinorUnits: 5 },
      {
        ...subscription,
        id: "usd",
        amountInMinorUnits: 1_000,
        currency: "USD",
        cycle: "monthly",
      },
    ];

    const totals = monthlyTotalsByCurrency(bills);
    expect(totals.get("THB")).toBeCloseTo(0.0083333333, 10);
    expect(totals.get("USD")).toBe(10);
  });
});

describe("isValidBill", () => {
  it.each(["", "2028-02-29"])("accepts the optional or valid date %s", (date) => {
    expect(isValidBill({ ...subscription, nextBillingDate: date })).toBe(true);
  });

  it.each(["2027-02-29", "2028-02-30", "2028-2-09"])(
    "rejects invalid or non-ISO date %s",
    (date) => {
      expect(isValidBill({ ...subscription, nextBillingDate: date })).toBe(false);
    },
  );

  it.each([0, -1, 1.5, Number.NaN, 9_999_999_901])(
    "rejects invalid minor unit amount %s",
    (amountInMinorUnits) => {
      expect(isValidBill({ ...subscription, amountInMinorUnits })).toBe(false);
    },
  );

  it("rejects a blank name", () => {
    expect(isValidBill({ ...subscription, name: "  " })).toBe(false);
  });
});

describe("getUpcomingBills", () => {
  it("includes today and sorts valid upcoming dates without changing the stored order", () => {
    const bills = [
      { ...subscription, id: "later", nextBillingDate: "2026-12-01" },
      { ...subscription, id: "past", nextBillingDate: "2026-11-27" },
      { ...subscription, id: "today", nextBillingDate: "2026-11-28" },
      { ...subscription, id: "missing" },
    ];

    expect(getUpcomingBills(bills, "2026-11-28").map((bill) => bill.id)).toEqual([
      "today",
      "later",
    ]);
    expect(bills.map((bill) => bill.id)).toEqual(["later", "past", "today", "missing"]);
  });
});
