import assert from "node:assert/strict";
import { Given, Then, When, type DataTable, type IWorld } from "@cucumber/cucumber";
import {
  getUpcomingBills,
  getUpcomingEntries,
  isBillClosed,
  isBillingCycle,
  isEstimatedBill,
  monthlyTotalMinorUnitsByCurrency,
  monthlyTotalsByCurrency,
  type Bill,
  type CustomDueDate,
} from "../../lib/bills";

interface TrackerWorld extends IWorld {
  bills: Bill[];
  today: string;
}

function parseCustomDates(raw: string | undefined): CustomDueDate[] | undefined {
  if (!raw?.trim()) return undefined;
  return raw.split(";").map((part) => {
    const [monthDay, amount] = part.split(":");
    const [month, day] = monthDay.split("-");
    return {
      month: Number(month),
      day: Number(day),
      amountInMinorUnits: Number(amount),
    };
  });
}

Given("the tracker has these subscriptions:", function (
  this: TrackerWorld,
  table: DataTable,
) {
  this.bills = table.hashes().map((row) => {
    assert(row.currency === "THB" || row.currency === "USD");
    assert(row.cycle === "monthly" || row.cycle === "annual");
    return {
      id: row.name,
      name: row.name,
      amountInMinorUnits: Number(row.amountInMinorUnits),
      currency: row.currency,
      cycle: row.cycle,
      nextBillingDate: row.nextBillingDate,
    };
  });
});

Given("the tracker has these billing-cycle subscriptions:", function (
  this: TrackerWorld,
  table: DataTable,
) {
  this.bills = table.hashes().map((row) => {
    assert(row.currency === "THB" || row.currency === "USD");
    assert(isBillingCycle(row.cycle));
    const recent = row.variableRecentAmounts?.trim()
      ? row.variableRecentAmounts.split(",").map(Number)
      : undefined;
    const customDates = parseCustomDates(row.customDates);
    return {
      id: row.name,
      name: row.name,
      amountInMinorUnits: Number(row.amountInMinorUnits),
      currency: row.currency,
      cycle: row.cycle,
      nextBillingDate: row.nextBillingDate ?? "",
      ...(row.trialEndDate?.trim() ? { trialEndDate: row.trialEndDate.trim() } : {}),
      ...(row.cycleInterval?.trim() ? { cycleInterval: Number(row.cycleInterval) } : {}),
      ...(row.installmentsTotal?.trim()
        ? { installmentsTotal: Number(row.installmentsTotal) }
        : {}),
      ...(row.installmentsPaid?.trim()
        ? { installmentsPaid: Number(row.installmentsPaid) }
        : {}),
      ...(recent ? { variableRecentAmounts: recent } : {}),
      ...(customDates ? { customDates } : {}),
    };
  });
});

When("I review the tracker on {string}", function (this: TrackerWorld, today: string) {
  this.today = today;
});

Then("the monthly average is {int} {word}", function (
  this: TrackerWorld,
  expected: number,
  currency: string,
) {
  assert(currency === "THB" || currency === "USD");
  assert.equal(monthlyTotalsByCurrency(this.bills).get(currency), expected);
});

Then("the display monthly average is {string} {word}", function (
  this: TrackerWorld,
  expected: string,
  currency: string,
) {
  assert(currency === "THB" || currency === "USD");
  const minor = monthlyTotalMinorUnitsByCurrency(this.bills).get(currency) ?? 0;
  assert.equal((minor / 100).toFixed(2), expected);
});

Then("the only upcoming bill is {string}", function (this: TrackerWorld, name: string) {
  assert.deepEqual(
    getUpcomingBills(this.bills, this.today).map((bill) => bill.name),
    [name],
  );
});

Then("{string} is flagged as an estimate", function (this: TrackerWorld, name: string) {
  const bill = this.bills.find((item) => item.name === name);
  assert(bill);
  assert.equal(isEstimatedBill(bill), true);
});

Then("{string} is closed and excluded from upcoming bills", function (
  this: TrackerWorld,
  name: string,
) {
  const bill = this.bills.find((item) => item.name === name);
  assert(bill);
  assert.equal(isBillClosed(bill), true);
  assert.equal(
    getUpcomingBills(this.bills, this.today).some((item) => item.name === name),
    false,
  );
});

Then("{string} is included in upcoming bills", function (this: TrackerWorld, name: string) {
  assert.equal(
    getUpcomingBills(this.bills, this.today).some((item) => item.name === name),
    true,
  );
});

Then("the upcoming bills in order are {string}", function (
  this: TrackerWorld,
  expectedList: string,
) {
  const expected = expectedList.split(",").map((s) => s.trim());
  assert.deepEqual(
    getUpcomingBills(this.bills, this.today).map((bill) => bill.name),
    expected,
  );
});

Then("{string} is in trial ending {string} with first charge {string}", function (
  this: TrackerWorld,
  name: string,
  trialEndDate: string,
  firstChargeDate: string,
) {
  const entry = getUpcomingEntries(this.bills, this.today).find(
    (item) => item.bill.name === name,
  );
  assert(entry);
  assert.equal(entry.inTrial, true);
  assert.equal(entry.trialEndDate, trialEndDate);
  assert.equal(entry.dueDate, firstChargeDate);
});
