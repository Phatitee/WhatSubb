import { describe, expect, it } from "vitest";
import {
  getUpcomingBills,
  getUpcomingEntries,
  isValidBill,
  isValidStoredBill,
  monthlyTotalMinorUnitsByCurrency,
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

  it("keeps THB and USD separate across all 9 cycles, excludes one_time and closed installments, and rounds half-up at display", () => {
    const bills: Bill[] = [
      { ...subscription, id: "monthly", cycle: "monthly", amountInMinorUnits: 34_900 },
      { ...subscription, id: "annual", cycle: "annual", amountInMinorUnits: 120_000 },
      { ...subscription, id: "weekly", cycle: "weekly", amountInMinorUnits: 10_000 },
      {
        ...subscription,
        id: "quarterly",
        cycle: "every_n_months",
        cycleInterval: 3,
        amountInMinorUnits: 90_000,
      },
      {
        ...subscription,
        id: "five-year",
        cycle: "every_n_years",
        cycleInterval: 5,
        amountInMinorUnits: 120_000,
      },
      {
        ...subscription,
        id: "open-inst",
        cycle: "installments",
        installmentsTotal: 10,
        installmentsPaid: 2,
        amountInMinorUnits: 100_000,
      },
      {
        ...subscription,
        id: "closed-inst",
        cycle: "installments",
        installmentsTotal: 10,
        installmentsPaid: 10,
        amountInMinorUnits: 500_000,
      },
      {
        ...subscription,
        id: "electric",
        cycle: "variable",
        amountInMinorUnits: 100_000,
        variableRecentAmounts: [120_000, 150_000, 180_000],
      },
      {
        ...subscription,
        id: "tuition",
        cycle: "custom_dates",
        amountInMinorUnits: 3_000_000,
        customDates: [
          { month: 5, day: 15, amountInMinorUnits: 1_500_000 },
          { month: 11, day: 15, amountInMinorUnits: 1_500_000 },
        ],
      },
      {
        ...subscription,
        id: "repair",
        cycle: "one_time",
        amountInMinorUnits: 500_000,
        nextBillingDate: "2026-12-20",
      },
      {
        ...subscription,
        id: "usd-weekly",
        currency: "USD",
        cycle: "weekly",
        amountInMinorUnits: 1_000,
      },
      {
        ...subscription,
        id: "usd-one-time",
        currency: "USD",
        cycle: "one_time",
        amountInMinorUnits: 50_000,
      },
    ];

    // THB exact sum in satang:
    // 34900 + 10000 + 43333.333... + 30000 + 2000 + 100000 + 0 + 150000 + 250000 + 0 = 620233.333...
    // Half-up -> 620233 satang = 6,202.33 THB
    // USD exact sum in cents: 1000 * 52 / 12 = 4333.333... -> 4333 cents = $43.33
    const minorTotals = monthlyTotalMinorUnitsByCurrency(bills);
    expect(minorTotals.get("THB")).toBe(620_233);
    expect(minorTotals.get("USD")).toBe(4_333);
  });

  it("omits currencies that only have one_time or closed installments", () => {
    const bills: Bill[] = [
      { ...subscription, id: "repair", cycle: "one_time", amountInMinorUnits: 500_000 },
      {
        ...subscription,
        id: "done",
        currency: "USD",
        cycle: "installments",
        installmentsTotal: 6,
        installmentsPaid: 6,
        amountInMinorUnits: 10_000,
      },
    ];
    expect(monthlyTotalsByCurrency(bills).size).toBe(0);
    expect(monthlyTotalMinorUnitsByCurrency(bills).size).toBe(0);
  });

  it("matches the car-cost worked example half-up display total (19,800.21 / 12 = 1,650.02)", () => {
    const totals = monthlyTotalMinorUnitsByCurrency([
      { ...subscription, cycle: "annual", amountInMinorUnits: 1_980_021 },
    ]);
    expect(totals.get("THB")).toBe(165_002);
  });
});

describe("isValidBill", () => {
  it.each(["", "2028-02-29"])("accepts the optional or valid date %s", (date) => {
    expect(isValidBill({ ...subscription, nextBillingDate: date })).toBe(true);
  });

  it.each(["2027-02-29", "2028-02-30", "2028-2-09", "0000-01-01"])(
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

  it("validates trialEndDate independently and requires trialEndDate <= nextBillingDate", () => {
    expect(
      isValidBill({ ...subscription, nextBillingDate: "", trialEndDate: "2026-12-20" }),
    ).toBe(true);
    expect(
      isValidBill({
        ...subscription,
        nextBillingDate: "2026-12-20",
        trialEndDate: "2026-12-20",
      }),
    ).toBe(true);
    expect(
      isValidBill({
        ...subscription,
        nextBillingDate: "2026-12-21",
        trialEndDate: "2026-12-20",
      }),
    ).toBe(true);
    expect(
      isValidBill({
        ...subscription,
        nextBillingDate: "2026-12-19",
        trialEndDate: "2026-12-20",
      }),
    ).toBe(false);
    expect(isValidBill({ ...subscription, trialEndDate: "2027-02-29" })).toBe(false);
  });

  it("accepts a stored bill whose trial ends after its billing date but rejects it as a new bill", () => {
    const legacy = {
      ...subscription,
      nextBillingDate: "2026-12-10",
      trialEndDate: "2026-12-20",
    };
    expect(isValidStoredBill(legacy)).toBe(true);
    expect(isValidBill(legacy)).toBe(false);
    expect(isValidStoredBill({ ...legacy, trialEndDate: "2027-02-29" })).toBe(false);
  });

  it("validates cycle-specific fields strictly for all 9 cycles", () => {
    expect(
      isValidBill({ ...subscription, cycle: "every_n_months", cycleInterval: 3 }),
    ).toBe(true);
    expect(
      isValidBill({ ...subscription, cycle: "every_n_months", cycleInterval: 1 }),
    ).toBe(false);
    expect(
      isValidBill({ ...subscription, cycle: "monthly", cycleInterval: 3 }),
    ).toBe(false);

    expect(
      isValidBill({
        ...subscription,
        cycle: "installments",
        installmentsTotal: 10,
        installmentsPaid: 0,
      }),
    ).toBe(true);
    expect(
      isValidBill({
        ...subscription,
        cycle: "installments",
        installmentsTotal: 10,
        installmentsPaid: 11,
      }),
    ).toBe(false);
    expect(
      isValidBill({
        ...subscription,
        cycle: "installments",
        installmentsTotal: 1,
        installmentsPaid: 0,
      }),
    ).toBe(false);

    expect(
      isValidBill({
        ...subscription,
        cycle: "variable",
        variableRecentAmounts: [120_000, 150_000],
      }),
    ).toBe(true);
    expect(
      isValidBill({
        ...subscription,
        cycle: "variable",
        variableRecentAmounts: [0],
      }),
    ).toBe(false);
    expect(
      isValidBill({
        ...subscription,
        cycle: "variable",
        variableRecentAmounts: [90_000, 120_000, 150_000, 180_000],
      }),
    ).toBe(false);

    expect(
      isValidBill({
        ...subscription,
        cycle: "custom_dates",
        amountInMinorUnits: 3_000_000,
        customDates: [
          { month: 5, day: 15, amountInMinorUnits: 1_500_000 },
          { month: 11, day: 15, amountInMinorUnits: 1_500_000 },
        ],
      }),
    ).toBe(true);
    expect(
      isValidBill({
        ...subscription,
        cycle: "custom_dates",
        amountInMinorUnits: 999_999,
        customDates: [{ month: 5, day: 15, amountInMinorUnits: 1_500_000 }],
      }),
    ).toBe(false);
    expect(
      isValidBill({
        ...subscription,
        cycle: "custom_dates",
        amountInMinorUnits: 100_000,
        customDates: [{ month: 2, day: 30, amountInMinorUnits: 100_000 }],
      }),
    ).toBe(false);
  });
});

describe("getUpcomingBills and getUpcomingEntries", () => {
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

  it("includes active trials sorted by trial end date, custom dates, one-time due bills, and excludes closed installments", () => {
    const bills: Bill[] = [
      {
        ...subscription,
        id: "trial-with-charge",
        name: "Streaming Trial",
        cycle: "monthly",
        amountInMinorUnits: 34_900,
        trialEndDate: "2026-12-18",
        nextBillingDate: "2026-12-19",
      },
      {
        ...subscription,
        id: "trial-only",
        name: "AI Tool Trial",
        cycle: "monthly",
        amountInMinorUnits: 70_000,
        trialEndDate: "2026-12-16",
        nextBillingDate: "",
      },
      {
        ...subscription,
        id: "custom",
        name: "Tuition",
        cycle: "custom_dates",
        amountInMinorUnits: 3_000_000,
        nextBillingDate: "",
        customDates: [
          { month: 12, day: 20, amountInMinorUnits: 1_500_000 },
          { month: 5, day: 15, amountInMinorUnits: 1_500_000 },
        ],
      },
      {
        ...subscription,
        id: "repair",
        name: "Car repair",
        cycle: "one_time",
        amountInMinorUnits: 500_000,
        nextBillingDate: "2026-12-17",
      },
      {
        ...subscription,
        id: "closed",
        name: "Finished insurance",
        cycle: "installments",
        installmentsTotal: 10,
        installmentsPaid: 10,
        amountInMinorUnits: 180_000,
        nextBillingDate: "2026-12-16",
      },
    ];

    const entries = getUpcomingEntries(bills, "2026-12-15");
    expect(entries.map((entry) => entry.bill.id)).toEqual([
      "trial-only",
      "repair",
      "trial-with-charge",
      "custom",
    ]);
    expect(entries[0]).toMatchObject({
      inTrial: true,
      trialEndDate: "2026-12-16",
      dueDate: null,
    });
    expect(entries[2]).toMatchObject({
      inTrial: true,
      trialEndDate: "2026-12-18",
      dueDate: "2026-12-19",
      amountInMinorUnits: 34_900,
    });
    expect(entries[3]).toMatchObject({
      inTrial: false,
      dueDate: "2026-12-20",
      amountInMinorUnits: 1_500_000,
    });
  });

  it("shows a custom-dates bill in trial with its first real charge after the trial end", () => {
    const tuition: Bill = {
      ...subscription,
      id: "tuition-trial",
      cycle: "custom_dates",
      amountInMinorUnits: 3_500_000,
      nextBillingDate: "",
      trialEndDate: "2026-12-01",
      customDates: [
        { month: 5, day: 15, amountInMinorUnits: 1_500_000 },
        { month: 11, day: 15, amountInMinorUnits: 2_000_000 },
      ],
    };

    expect(getUpcomingEntries([tuition], "2026-04-01")).toEqual([
      expect.objectContaining({
        inTrial: true,
        trialEndDate: "2026-12-01",
        sortDate: "2026-12-01",
        dueDate: "2027-05-15",
        amountInMinorUnits: 1_500_000,
      }),
    ]);
  });
});
