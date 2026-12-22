import { describe, expect, it } from "vitest";
import { accountBill } from "../../lib/tracker-api";
import { advanceDueDate, isValidStoredBill, type Bill } from "../../lib/bills";
import {
  billsInSpace,
  renewalDefaults,
  suggestVehicleBillName,
  vehicleAnnualEstimate,
  vehicleSummary,
} from "../../lib/vehicles";

// Expected values come from the Feature List, appendix B, and the approved test plan.
const TODAY = "2027-01-10";

function bill(overrides: Partial<Bill> = {}): Bill {
  return {
    id: "tax",
    name: "Vehicle tax · Civic",
    amountInMinorUnits: 115500,
    currency: "THB",
    cycle: "annual",
    category: "vehicle",
    nextBillingDate: "2027-01-20",
    vehicleId: "civic",
    vehicleRenewalType: "annual_tax",
    ...overrides,
  };
}

const civicYear: Bill[] = [
  bill(),
  bill({ id: "prb", name: "Compulsory insurance · Civic", amountInMinorUnits: 64521, vehicleRenewalType: "compulsory_insurance", nextBillingDate: "2027-01-18" }),
  bill({ id: "ins", name: "Car insurance · Civic", amountInMinorUnits: 1800000, vehicleRenewalType: "voluntary_insurance", nextBillingDate: "2027-02-05" }),
];

describe("C-25 vehicle annual estimate", () => {
  it("1. adds the active recurring bills of one vehicle: 19,800.21 baht a year", () => {
    expect(vehicleAnnualEstimate(civicYear)).toEqual([{ currency: "THB", amountInMinorUnits: 1980021, estimated: false }]);
  });

  it("2. keeps THB and USD apart", () => {
    const withUsd = [...civicYear, bill({ id: "app", name: "Dashcam cloud", currency: "USD", cycle: "monthly", amountInMinorUnits: 1200, vehicleRenewalType: "other" })];
    expect(vehicleAnnualEstimate(withUsd)).toEqual([
      { currency: "THB", amountInMinorUnits: 1980021, estimated: false },
      { currency: "USD", amountInMinorUnits: 14400, estimated: false },
    ]);
  });

  it("3. leaves out paused, cancelled, expired, one-time and finished instalment bills", () => {
    const bills = [
      bill({ status: "cancelled" }),
      civicYear[1],
      civicYear[2],
      bill({ id: "repair", name: "Repair", cycle: "one_time", amountInMinorUnits: 500000 }),
      bill({ id: "paused", status: "paused", amountInMinorUnits: 99900 }),
      bill({ id: "expired", status: "expired", amountInMinorUnits: 99900 }),
      bill({ id: "loan", cycle: "installments", installmentsTotal: 10, installmentsPaid: 10, amountInMinorUnits: 300000 }),
    ];
    expect(vehicleAnnualEstimate(bills)).toEqual([{ currency: "THB", amountInMinorUnits: 1864521, estimated: false }]);
  });

  it("marks a total that includes a variable bill as an estimate", () => {
    const bills = [bill({ cycle: "variable", amountInMinorUnits: 10000, variableRecentAmounts: [10000, 20000, 30000] })];
    expect(vehicleAnnualEstimate(bills)).toEqual([{ currency: "THB", amountInMinorUnits: 240000, estimated: true }]);
  });

  it("returns nothing for a vehicle without recurring bills", () => {
    expect(vehicleAnnualEstimate([])).toEqual([]);
  });
});

describe("C-25 vehicle summary", () => {
  it("4. counts an overdue renewal and picks the nearest upcoming one, today included", () => {
    const bills = [
      bill({ nextBillingDate: "2027-01-05" }),
      bill({ id: "prb", name: "Compulsory insurance · Civic", vehicleRenewalType: "compulsory_insurance", amountInMinorUnits: 64521, nextBillingDate: TODAY }),
      civicYear[2],
      bill({ id: "other-car", vehicleId: "jazz", nextBillingDate: "2027-01-11" }),
    ];
    const summary = vehicleSummary(bills, "civic", TODAY);
    expect(summary.overdueCount).toBe(1);
    expect(summary.next).toEqual({ billId: "prb", date: TODAY, renewalType: "compulsory_insurance" });
    expect(summary.billCount).toBe(3);
    expect(summary.activeCount).toBe(3);
  });

  it("ignores inactive bills for next and overdue", () => {
    const summary = vehicleSummary([bill({ status: "cancelled", nextBillingDate: "2027-01-01" })], "civic", TODAY);
    expect(summary).toMatchObject({ overdueCount: 0, next: null, billCount: 1, activeCount: 0, annual: [] });
  });
});

describe("C-11–C-14 renewal defaults", () => {
  it("5. suggests a readable name and yearly cycle, never an amount or a date", () => {
    expect(suggestVehicleBillName("annual_tax", "Civic")).toBe("Vehicle tax · Civic");
    expect(suggestVehicleBillName("compulsory_insurance", "Civic")).toBe("Compulsory insurance · Civic");
    expect(renewalDefaults("annual_tax")).toEqual({ cycle: "annual", category: "vehicle" });
    expect(renewalDefaults("inspection")).toEqual({ cycle: "annual", category: "vehicle" });
    expect(renewalDefaults("maintenance")).toEqual({ cycle: null, category: "vehicle" });
    expect(renewalDefaults("other")).toEqual({ cycle: null, category: "vehicle" });
    expect(Object.keys(renewalDefaults("voluntary_insurance"))).toEqual(["cycle", "category"]);
  });

  it("keeps a name the user typed", () => {
    expect(suggestVehicleBillName("annual_tax", "Civic", { current: "My tax", lastSuggested: "" })).toBe("My tax");
    expect(suggestVehicleBillName("annual_tax", "Jazz", { current: "Vehicle tax · Civic", lastSuggested: "Vehicle tax · Civic" })).toBe("Vehicle tax · Jazz");
    expect(suggestVehicleBillName("annual_tax", "Civic", { current: "  ", lastSuggested: "" })).toBe("Vehicle tax · Civic");
  });
});

describe("Spaces", () => {
  const bills: Bill[] = [
    bill(),
    bill({ id: "jazz-tax", vehicleId: "jazz" }),
    bill({ id: "netflix", name: "Netflix", category: "subscription", cycle: "monthly", vehicleId: undefined, vehicleRenewalType: undefined }),
  ];

  it("6. shows every bill once in All bills and only linked bills in a vehicle", () => {
    expect(billsInSpace(bills, { kind: "all" }).map((b) => b.id)).toEqual(["tax", "jazz-tax", "netflix"]);
    expect(billsInSpace(bills, { kind: "vehicles" }).map((b) => b.id)).toEqual(["tax", "jazz-tax"]);
    expect(billsInSpace(bills, { kind: "vehicles", vehicleId: "civic" }).map((b) => b.id)).toEqual(["tax"]);
    // Category filters still apply on top of a space.
    const civic = billsInSpace(bills, { kind: "vehicles", vehicleId: "civic" });
    expect(civic.filter((b) => b.category === "subscription")).toEqual([]);
  });
});

describe("Vehicle fields on stored bills", () => {
  it("7. a paid annual renewal on 29 Feb moves to 28 Feb, then back to 29 Feb in a leap year", () => {
    const leap = bill({ nextBillingDate: "2028-02-29", billingAnchorDay: 29 });
    expect(advanceDueDate(leap, "2028-02-29")).toBe("2029-02-28");
    expect(advanceDueDate(leap, "2031-02-28")).toBe("2032-02-29");
  });

  it("maps vehicle fields from the API and keeps unlinked bills valid", () => {
    const row = { id: "a", name: "Tax", amountInMinorUnits: 115500, currency: "THB" as const, cycle: "annual" as const, version: 1 };
    expect(accountBill({ ...row, vehicleId: "11111111-1111-4111-8111-111111111111", vehicleRenewalType: "annual_tax" })).toMatchObject({
      vehicleId: "11111111-1111-4111-8111-111111111111",
      vehicleRenewalType: "annual_tax",
    });
    const plain = accountBill({ ...row, vehicleId: null, vehicleRenewalType: null });
    expect(plain.vehicleId).toBeUndefined();
    expect(plain.vehicleRenewalType).toBeUndefined();
  });

  it("rejects a renewal type without a vehicle, or an unknown type", () => {
    expect(isValidStoredBill(bill({ vehicleId: undefined }))).toBe(false);
    expect(isValidStoredBill(bill({ vehicleRenewalType: "fuel" as never }))).toBe(false);
    expect(isValidStoredBill(bill())).toBe(true);
  });
});
