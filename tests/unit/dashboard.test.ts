import { describe, expect, it } from "vitest";
import { money, type Bill } from "../../lib/bills";
import {
  agendaEntries,
  agendaTotalsByCurrency,
  billCategory,
  calendarEntries,
  categoryAverages,
  forecastMonths,
  forecastPeakSummary,
  humanDueHeadline,
  humanEntryTiming,
  rangeEntries,
  stampAngle,
  weekDays,
  weekStart,
} from "../../lib/dashboard";

function bill(overrides: Partial<Bill> = {}): Bill {
  return {
    id: "netflix",
    name: "Netflix",
    currency: "THB",
    cycle: "monthly",
    amountInMinorUnits: 24900,
    nextBillingDate: "2028-01-31",
    ...overrides,
  };
}

describe("dashboard schedule", () => {
  it("includes today through day 29 and only the stored overdue charge", () => {
    const entries = agendaEntries(
      [
        bill({ id: "past", cycle: "weekly", nextBillingDate: "2028-01-16" }),
        bill(),
        bill({ id: "outside", nextBillingDate: "2028-03-01" }),
      ],
      "2028-01-31",
    );
    expect(entries.filter(({ bill }) => bill.id === "netflix").map(({ date }) => date))
      .toEqual(["2028-01-31", "2028-02-29"]);
    expect(entries.filter(({ bill }) => bill.id === "past").map(({ date }) => date))
      .toEqual(["2028-01-16", "2028-02-06", "2028-02-13", "2028-02-20", "2028-02-27"]);
    expect(entries.some(({ bill }) => bill.id === "outside")).toBe(false);
  });

  it("combines a same-day trial and charge and keeps earlier trial-only dates", () => {
    const entries = agendaEntries([
      bill({ trialEndDate: "2028-01-31" }),
      bill({ id: "trial", trialEndDate: "2028-02-02", nextBillingDate: "2028-03-02" }),
    ], "2028-01-31");
    expect(entries.map(({ date, amountInMinorUnits, trialEnds }) => [date, amountInMinorUnits, trialEnds]))
      .toEqual([
        ["2028-01-31", 24900, true],
        ["2028-02-02", null, true],
        ["2028-02-29", 24900, false],
      ]);
  });

  it("keeps a 31st-day anchor after a leap-year February", () => {
    expect(calendarEntries([bill()], "2028-02-01").map(({ date }) => date)).toEqual(["2028-02-29"]);
    expect(calendarEntries([bill()], "2028-03-01").map(({ date }) => date)).toEqual(["2028-03-31"]);
  });

  it("assigns all charges on a day to that month across the new year", () => {
    const bills = [
      bill({ nextBillingDate: "2027-12-31" }),
      bill({ id: "spotify", name: "Spotify", nextBillingDate: "2027-12-31" }),
      bill({ id: "january", nextBillingDate: "2028-01-01" }),
    ];
    expect(calendarEntries(bills, "2027-12-01").map(({ bill }) => bill.id)).toEqual(["netflix", "spotify"]);
    expect(calendarEntries(bills, "2028-01-01")[0]?.date).toBe("2028-01-01");
  });

  it("forecasts twelve months with separate currencies and skips past charges in the current month", () => {
    const bills = [
      bill({ cycle: "annual", nextBillingDate: "2028-02-29", amountInMinorUnits: 150000 }),
      bill({ cycle: "annual", nextBillingDate: "2028-02-28", amountInMinorUnits: 1200000 }),
      bill({ cycle: "annual", nextBillingDate: "2028-02-01", amountInMinorUnits: 600000 }),
      bill({ cycle: "one_time", nextBillingDate: "2028-02-29", currency: "USD", amountInMinorUnits: 1000 }),
      bill({ cycle: "one_time", nextBillingDate: "2028-01-30", amountInMinorUnits: 100 }),
    ];
    const forecast = forecastMonths(bills, "2028-01-31");
    expect(forecast).toHaveLength(12);
    expect(forecast[0]).toEqual({ month: "2028-01-01", totals: new Map() });
    expect(forecast[1]).toEqual({ month: "2028-02-01", totals: new Map([["THB", 1950000], ["USD", 1000]]) });
    expect(forecast[11].month).toBe("2028-12-01");
    expect(forecastMonths([], "2028-12-31")[11].month).toBe("2029-11-01");
  });

  it("uses actual custom-date amounts, variable estimates and remaining installments", () => {
    const forecast = forecastMonths([
      bill({ cycle: "installments", installmentsTotal: 10, installmentsPaid: 9, amountInMinorUnits: 100000 }),
      bill({ cycle: "one_time", currency: "USD", amountInMinorUnits: 500 }),
      bill({ cycle: "variable", variableRecentAmounts: [120000, 150000, 180000] }),
      bill({ cycle: "custom_dates", nextBillingDate: "", customDates: [
        { month: 2, day: 29, amountInMinorUnits: 8100 },
        { month: 2, day: 29, amountInMinorUnits: 1900 },
      ] }),
      bill({ cycle: "every_n_months", cycleInterval: 3, amountInMinorUnits: 90000 }),
      bill({ cycle: "every_n_years", cycleInterval: 2, amountInMinorUnits: 60000 }),
    ], "2028-01-31");
    expect(forecast[0].totals).toEqual(new Map([["THB", 400000], ["USD", 500]]));
    expect(forecast[1].totals).toEqual(new Map([["THB", 160000]]));
    expect(forecast[2].totals).toEqual(new Map([["THB", 150000]]));
    expect(forecast[3].totals).toEqual(new Map([["THB", 240000]]));
  });
});

describe("monthly category averages", () => {
  it("groups exact averages by currency and persisted API category and excludes one-time charges", () => {
    const totals = categoryAverages([
      bill({ category: "subscription", cycle: "annual", amountInMinorUnits: 120000 }),
      bill({ name: "Internet", category: "home_utilities", cycle: "every_n_months", cycleInterval: 3, amountInMinorUnits: 90000 }),
      bill({ name: "Something else", currency: "USD", amountInMinorUnits: 1000 }),
      bill({ name: "Netflix", category: "subscription", cycle: "one_time", currency: "USD", amountInMinorUnits: 500 }),
    ]);
    expect(totals.get("THB")).toEqual(new Map([["Subscriptions", 10000], ["Home & utilities", 30000]]));
    expect(totals.get("USD")).toEqual(new Map([["Other", 1000]]));
  });

  it("includes undated bills and rounds a group after summing", () => {
    const bills = [
      bill({ category: "subscription", nextBillingDate: "", cycle: "annual", amountInMinorUnits: 120005 }),
      bill({ category: "subscription", nextBillingDate: "", cycle: "annual", amountInMinorUnits: 5 }),
    ];
    expect(categoryAverages(bills).get("THB")?.get("Subscriptions")).toBe(10001);
    expect(forecastMonths(bills, "2028-01-31").every(({ totals }) => !totals.size)).toBe(true);
  });

  it("maps API category slugs directly without guessing from bill names", () => {
    expect(billCategory({ category: "subscription" })).toBe("Subscriptions");
    expect(billCategory({ category: "vehicle" })).toBe("Vehicles");
    expect(billCategory({ category: "insurance_health" })).toBe("Insurance & health");
    expect(billCategory({})).toBe("Other");
  });
});

describe("receipt totals, human microcopy, and stamps", () => {
  const fmt = (minor: number, currency: Bill["currency"]) => money(minor / 100, currency);

  it("totals agenda charges per currency without mixing currencies or counting trial-only rows", () => {
    const entries = agendaEntries([
      bill({ id: "nf", name: "Netflix", currency: "THB", amountInMinorUnits: 34900, nextBillingDate: "2028-02-04" }),
      bill({ id: "sp", name: "Spotify", currency: "THB", amountInMinorUnits: 14900, nextBillingDate: "2028-02-10" }),
      bill({ id: "no", name: "Notion", currency: "USD", amountInMinorUnits: 1000, nextBillingDate: "2028-02-09" }),
      bill({ id: "hs", name: "Headspace", currency: "USD", amountInMinorUnits: 699, trialEndDate: "2028-02-05", nextBillingDate: "2028-03-05" }),
    ], "2028-02-01");
    expect(agendaTotalsByCurrency(entries)).toEqual(new Map([["THB", 49800], ["USD", 1000]]));
  });

  it("writes human headlines for near-term bills, quiet weeks, overdue items, and empty windows", () => {
    const fridayBill = agendaEntries([
      bill({ name: "Netflix", amountInMinorUnits: 34900, nextBillingDate: "2028-02-04" }),
    ], "2028-02-01");
    expect(humanDueHeadline(fridayBill, "2028-02-01", fmt)).toBe("Netflix takes ฿349.00 on Friday.");

    const quietWeek = agendaEntries([
      bill({ name: "Spotify", amountInMinorUnits: 14900, nextBillingDate: "2028-02-08" }),
    ], "2028-02-01");
    expect(humanDueHeadline(quietWeek, "2028-02-01", fmt)).toBe("Quiet week — nothing due until the 8th.");

    const overdueAndNext = agendaEntries([
      bill({ id: "el", name: "Electricity", cycle: "variable", amountInMinorUnits: 184300, nextBillingDate: "2028-01-29" }),
      bill({ id: "nf", name: "Netflix", amountInMinorUnits: 34900, nextBillingDate: "2028-02-04" }),
    ], "2028-02-01");
    expect(humanDueHeadline(overdueAndNext, "2028-02-01", fmt)).toBe(
      "Electricity is 3 days overdue · Netflix takes ฿349.00 on Friday.",
    );

    expect(humanDueHeadline([], "2028-02-01", fmt)).toBe("Quiet stretch — nothing due in the next 30 days.");
  });

  it("describes individual receipt rows and 12-month peak spikes clearly", () => {
    const overdue = agendaEntries([
      bill({ id: "el", name: "Electricity", nextBillingDate: "2028-01-31" }),
    ], "2028-02-01")[0];
    expect(humanEntryTiming(overdue, "2028-02-01")).toBe("1 day overdue");

    const forecast = forecastMonths([
      bill({ id: "nf", name: "Netflix", amountInMinorUnits: 34900, nextBillingDate: "2028-02-04" }),
      bill({ id: "car", name: "Car insurance", cycle: "annual", amountInMinorUnits: 1250000, nextBillingDate: "2028-04-15" }),
    ], "2028-02-01");
    const peak = forecastPeakSummary(forecast, "THB", fmt);
    expect(peak.peakIndex).toBe(2);
    expect(peak.headline).toContain("April");
    expect(peak.headline).toContain("฿12,849.00");
  });

  it("produces deterministic, slightly varied non-zero stamp angles", () => {
    const a = stampAngle("netflix:2028-02-04");
    const b = stampAngle("spotify:2028-02-10");
    expect(a).toBe(stampAngle("netflix:2028-02-04"));
    expect(Math.abs(a)).toBeGreaterThanOrEqual(1.5);
    expect(Math.abs(a)).toBeLessThanOrEqual(6);
    expect(a).not.toBe(b);
  });

  it("computes Monday-anchored 7-day weeks and range entries across month boundaries", () => {
    // 2026-12-17 is Thursday -> week starts Monday 2026-12-14
    const mon = weekStart("2026-12-17");
    expect(mon).toBe("2026-12-14");
    expect(weekDays(mon)).toEqual([
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
      "2026-12-19",
      "2026-12-20",
    ]);
    // 2028-01-31 is Monday -> crosses into leap-year February
    const leapDays = weekDays(weekStart("2028-01-31"));
    expect(leapDays[0]).toBe("2028-01-31");
    expect(leapDays[6]).toBe("2028-02-06");
    const items = rangeEntries(
      [
        bill({ id: "a", nextBillingDate: "2028-01-31" }),
        bill({ id: "b", nextBillingDate: "2028-02-05" }),
        bill({ id: "c", nextBillingDate: "2028-02-07" }),
      ],
      leapDays[0],
      "2028-02-07",
    );
    expect(items.map((item) => item.bill.id)).toEqual(["a", "b"]);
  });
});
