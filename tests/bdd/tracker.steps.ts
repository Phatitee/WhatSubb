import assert from "node:assert/strict";
import { Given, Then, When, type DataTable, type IWorld } from "@cucumber/cucumber";
import {
  getUpcomingBills,
  monthlyTotalsByCurrency,
  type Bill,
} from "../../lib/bills";

interface TrackerWorld extends IWorld {
  bills: Bill[];
  today: string;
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

Then("the only upcoming bill is {string}", function (this: TrackerWorld, name: string) {
  assert.deepEqual(getUpcomingBills(this.bills, this.today).map((bill) => bill.name), [name]);
});
