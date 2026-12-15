import { describe, expect, it } from "vitest";
import {
  addDays,
  addMonths,
  addYears,
  advanceDueDate,
  daysUntil,
  getNextDueAmountInMinorUnits,
  getNextDueDate,
  isBillClosed,
  isEstimatedBill,
  isInTrial,
  monthlyAverageMinorUnits,
  roundHalfUpMinorUnits,
} from "../../lib/cycles";
import type { Bill } from "../../lib/bills";

const base: Bill = {
  id: "item-1",
  name: "Test bill",
  amountInMinorUnits: 34_900,
  currency: "THB",
  cycle: "monthly",
  nextBillingDate: "2026-12-15",
};

describe("calendar date arithmetic", () => {
  it("adds days across month, leap-day, and year boundaries", () => {
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(addDays("2028-02-25", 7)).toBe("2028-03-03");
    expect(addDays("2027-02-25", 7)).toBe("2027-03-04");
  });

  it("adds months and clamps month-end dates to the target month last day", () => {
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2026-03-31", 1)).toBe("2026-04-30");
    expect(addMonths("2026-01-31", 3)).toBe("2026-04-30");
    expect(addMonths("2027-08-31", 6)).toBe("2028-02-29");
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
  });

  it("adds years and clamps Feb 29 in non-leap target years", () => {
    expect(addYears("2028-02-29", 1)).toBe("2029-02-28");
    expect(addYears("2028-02-29", 4)).toBe("2032-02-29");
    expect(addYears("2028-02-29", 5)).toBe("2033-02-28");
    expect(addYears("2026-06-15", 5)).toBe("2031-06-15");
  });

  it("computes calendar day differences without time-zone drift", () => {
    expect(daysUntil("2026-12-15", "2026-12-15")).toBe(0);
    expect(daysUntil("2026-12-15", "2026-12-18")).toBe(3);
    expect(daysUntil("2026-12-15", "2026-12-14")).toBe(-1);
    expect(daysUntil("2028-02-28", "2028-03-01")).toBe(2);
  });
});

describe("roundHalfUpMinorUnits", () => {
  it("rounds exact rationals half-up to integer minor units", () => {
    expect(roundHalfUpMinorUnits(BigInt(120_000), BigInt(12))).toBe(10_000);
    expect(roundHalfUpMinorUnits(BigInt(520_000), BigInt(12))).toBe(43_333);
    expect(roundHalfUpMinorUnits(BigInt(1_980_021), BigInt(12))).toBe(165_002);
    expect(roundHalfUpMinorUnits(BigInt(201), BigInt(2))).toBe(101);
    expect(roundHalfUpMinorUnits(BigInt(199), BigInt(2))).toBe(100);
  });
});

describe("monthlyAverageMinorUnits (Feature List Appendix A)", () => {
  it("monthly: 349 THB -> 349.00 THB/month", () => {
    expect(monthlyAverageMinorUnits({ ...base, cycle: "monthly", amountInMinorUnits: 34_900 })).toBe(
      34_900,
    );
  });

  it("annual: 1,200 THB -> 100.00 THB/month and 19,800.21 THB -> 1,650.02 THB/month", () => {
    expect(monthlyAverageMinorUnits({ ...base, cycle: "annual", amountInMinorUnits: 120_000 })).toBe(
      10_000,
    );
    expect(
      monthlyAverageMinorUnits({ ...base, cycle: "annual", amountInMinorUnits: 1_980_021 }),
    ).toBe(165_002);
  });

  it("weekly: 100 THB -> 433.33 THB/month", () => {
    expect(monthlyAverageMinorUnits({ ...base, cycle: "weekly", amountInMinorUnits: 10_000 })).toBe(
      43_333,
    );
  });

  it("every_n_months: every 3 months 900 THB -> 300.00 THB/month", () => {
    expect(
      monthlyAverageMinorUnits({
        ...base,
        cycle: "every_n_months",
        cycleInterval: 3,
        amountInMinorUnits: 90_000,
      }),
    ).toBe(30_000);
  });

  it("every_n_years: every 5 years 1,200 THB -> 20.00 THB/month", () => {
    expect(
      monthlyAverageMinorUnits({
        ...base,
        cycle: "every_n_years",
        cycleInterval: 5,
        amountInMinorUnits: 120_000,
      }),
    ).toBe(2_000);
  });

  it("installments: counts per-instalment amount until closed, then 0", () => {
    const open: Bill = {
      ...base,
      cycle: "installments",
      amountInMinorUnits: 180_000,
      installmentsTotal: 10,
      installmentsPaid: 9,
    };
    const closed: Bill = { ...open, installmentsPaid: 10 };

    expect(isBillClosed(open)).toBe(false);
    expect(monthlyAverageMinorUnits(open)).toBe(180_000);
    expect(isBillClosed(closed)).toBe(true);
    expect(monthlyAverageMinorUnits(closed)).toBe(0);
  });

  it("variable: averages last 3 paid amounts, falls back to entered amount, flagged as estimate", () => {
    const withFour: Bill = {
      ...base,
      cycle: "variable",
      amountInMinorUnits: 100_000,
      variableRecentAmounts: [90_000, 120_000, 150_000, 180_000],
    };
    const withTwo: Bill = {
      ...base,
      cycle: "variable",
      amountInMinorUnits: 100_000,
      variableRecentAmounts: [120_000, 150_000],
    };
    const noHistory: Bill = {
      ...base,
      cycle: "variable",
      amountInMinorUnits: 110_000,
    };

    expect(isEstimatedBill(withFour)).toBe(true);
    expect(isEstimatedBill(base)).toBe(false);
    expect(monthlyAverageMinorUnits(withFour)).toBe(150_000);
    expect(monthlyAverageMinorUnits(withTwo)).toBe(135_000);
    expect(monthlyAverageMinorUnits(noHistory)).toBe(110_000);
  });

  it("custom_dates: sums the year's amounts and divides by 12", () => {
    const tuition: Bill = {
      ...base,
      cycle: "custom_dates",
      amountInMinorUnits: 3_000_000,
      nextBillingDate: "",
      customDates: [
        { month: 5, day: 15, amountInMinorUnits: 1_500_000 },
        { month: 11, day: 15, amountInMinorUnits: 1_500_000 },
      ],
    };
    expect(monthlyAverageMinorUnits(tuition)).toBe(250_000);
  });

  it("one_time: excluded from monthly average (0)", () => {
    expect(
      monthlyAverageMinorUnits({ ...base, cycle: "one_time", amountInMinorUnits: 500_000 }),
    ).toBe(0);
  });
});

describe("advanceDueDate and getNextDueDate", () => {
  it("advances each repeating cycle by its rule", () => {
    expect(advanceDueDate({ ...base, cycle: "monthly" }, "2028-01-31")).toBe("2028-02-29");
    expect(advanceDueDate({ ...base, cycle: "annual" }, "2028-02-29")).toBe("2029-02-28");
    expect(advanceDueDate({ ...base, cycle: "weekly" }, "2026-12-28")).toBe("2027-01-04");
    expect(
      advanceDueDate({ ...base, cycle: "every_n_months", cycleInterval: 3 }, "2026-01-31"),
    ).toBe("2026-04-30");
    expect(
      advanceDueDate({ ...base, cycle: "every_n_years", cycleInterval: 5 }, "2028-02-29"),
    ).toBe("2033-02-28");
    expect(advanceDueDate({ ...base, cycle: "variable" }, "2027-01-31")).toBe("2027-02-28");
  });

  it("closes installments when advancing past the last instalment and never repeats one_time", () => {
    expect(
      advanceDueDate(
        { ...base, cycle: "installments", installmentsTotal: 10, installmentsPaid: 8 },
        "2026-01-31",
      ),
    ).toBe("2026-02-28");
    expect(
      advanceDueDate(
        { ...base, cycle: "installments", installmentsTotal: 10, installmentsPaid: 9 },
        "2026-01-31",
      ),
    ).toBeNull();
    expect(advanceDueDate({ ...base, cycle: "one_time" }, "2026-12-20")).toBeNull();
  });

  it("computes next due date and due amount for custom_dates across year rollover and leap day", () => {
    const tuition: Bill = {
      ...base,
      cycle: "custom_dates",
      amountInMinorUnits: 3_500_000,
      nextBillingDate: "",
      customDates: [
        { month: 5, day: 15, amountInMinorUnits: 1_500_000 },
        { month: 11, day: 15, amountInMinorUnits: 2_000_000 },
      ],
    };

    expect(getNextDueDate(tuition, "2026-06-01")).toBe("2026-11-15");
    expect(getNextDueAmountInMinorUnits(tuition, "2026-06-01")).toBe(2_000_000);
    expect(getNextDueDate(tuition, "2026-11-15")).toBe("2026-11-15");
    expect(getNextDueDate(tuition, "2026-11-16")).toBe("2027-05-15");
    expect(getNextDueAmountInMinorUnits(tuition, "2026-11-16")).toBe(1_500_000);
    expect(advanceDueDate(tuition, "2026-11-15")).toBe("2027-05-15");

    const leapCustom: Bill = {
      ...base,
      cycle: "custom_dates",
      amountInMinorUnits: 100_000,
      nextBillingDate: "",
      customDates: [{ month: 2, day: 29, amountInMinorUnits: 100_000 }],
    };
    expect(getNextDueDate(leapCustom, "2027-01-01")).toBe("2027-02-28");
    expect(getNextDueDate(leapCustom, "2028-01-01")).toBe("2028-02-29");
    expect(advanceDueDate(leapCustom, "2028-02-29")).toBe("2029-02-28");
  });

  it("returns null next due date for closed installments or missing dates", () => {
    expect(
      getNextDueDate(
        {
          ...base,
          cycle: "installments",
          installmentsTotal: 3,
          installmentsPaid: 3,
          nextBillingDate: "2026-12-20",
        },
        "2026-12-15",
      ),
    ).toBeNull();
    expect(getNextDueDate({ ...base, nextBillingDate: "" }, "2026-12-15")).toBeNull();
  });
});

describe("isInTrial", () => {
  it("treats today <= trialEndDate as in trial and later dates as ended", () => {
    expect(isInTrial({ trialEndDate: "2026-12-20" }, "2026-12-15")).toBe(true);
    expect(isInTrial({ trialEndDate: "2026-12-20" }, "2026-12-20")).toBe(true);
    expect(isInTrial({ trialEndDate: "2026-12-20" }, "2026-12-21")).toBe(false);
    expect(isInTrial({ trialEndDate: "" }, "2026-12-15")).toBe(false);
    expect(isInTrial({}, "2026-12-15")).toBe(false);
  });
});
