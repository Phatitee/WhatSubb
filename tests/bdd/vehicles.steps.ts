import assert from "node:assert/strict";
import { Given, Then, When, type IWorld } from "@cucumber/cucumber";
import { advanceDueDate, isValidStoredBill, type Bill } from "../../lib/bills";
import { agendaEntries } from "../../lib/dashboard";
import { validateConfirmationFields } from "../../lib/discovery";
import {
  isVehicleRenewalType,
  renewalDefaults,
  suggestVehicleBillName,
} from "../../lib/vehicles";
import { billsInSpace } from "../../lib/spaces";

// Rule-level acceptance for vehicle bills. The API checks are in apps/api/test/integration/vehicles.test.ts.
interface VehicleWorld extends IWorld {
  vehicles: Map<string, string>;
  bills: Bill[];
  today: string;
  nextDue: string | null;
  candidate: Record<string, unknown>;
  confirmation: ReturnType<typeof validateConfirmationFields> | null;
}

function current(world: VehicleWorld) {
  return world.bills[world.bills.length - 1];
}

Given("a bill {string} of {int} THB monthly due {string} with no vehicle", function (
  this: VehicleWorld, name: string, amount: number, due: string,
) {
  this.bills = [{ id: name, name, amountInMinorUnits: amount, currency: "THB", cycle: "monthly", nextBillingDate: due }];
});

Given("a vehicle {string}", function (this: VehicleWorld, name: string) {
  this.vehicles = new Map([[name, `vehicle-${name.toLowerCase()}`]]);
  this.bills = [];
});

Given("a {string} bill for {string} of {int} THB yearly due {string}", function (
  this: VehicleWorld, type: string, vehicle: string, amount: number, due: string,
) {
  assert(isVehicleRenewalType(type));
  const defaults = renewalDefaults(type);
  this.bills.push({
    id: `${type}-${vehicle}`,
    name: suggestVehicleBillName(type, vehicle),
    amountInMinorUnits: amount,
    currency: "THB",
    cycle: defaults.cycle ?? "annual",
    category: defaults.category,
    nextBillingDate: due,
    billingAnchorDay: Number(due.slice(8, 10)),
    vehicleId: this.vehicles.get(vehicle),
    vehicleRenewalType: type,
  });
});

When("I review the schedule on {string}", function (this: VehicleWorld, today: string) {
  this.today = today;
});

When("I mark the bill paid for {string}", function (this: VehicleWorld, due: string) {
  this.nextDue = advanceDueDate(current(this), due);
});

Then("the bill is valid to save", function (this: VehicleWorld) {
  assert.equal(isValidStoredBill(current(this)), true);
});

Then("the bill is named {string}", function (this: VehicleWorld, name: string) {
  assert.equal(current(this).name, name);
});

Then("the bill appears once in {string}", function (this: VehicleWorld, space: string) {
  const shown = billsInSpace(this.bills, space === "Vehicles" ? { kind: "vehicles" } : { kind: "all" });
  assert.equal(shown.filter((b) => b.id === current(this).id).length, 1);
});

Then("the bill does not appear in {string}", function (this: VehicleWorld, space: string) {
  assert.equal(space, "Vehicles");
  assert.equal(billsInSpace(this.bills, { kind: "vehicles" }).length, 0);
});

Then("the bill appears once in vehicle {string}", function (this: VehicleWorld, vehicle: string) {
  const shown = billsInSpace(this.bills, { kind: "vehicles", vehicleId: this.vehicles.get(vehicle) });
  assert.deepEqual(shown.map((b) => b.id), [current(this).id]);
});

Then("the schedule shows {string} on {string} exactly once", function (
  this: VehicleWorld, name: string, date: string,
) {
  const entries = agendaEntries(this.bills, this.today).filter((e) => e.bill.name === name);
  assert.deepEqual(entries.map((e) => e.date), [date]);
});

Then("the next due date is {string}", function (this: VehicleWorld, date: string) {
  assert.equal(this.nextDue, date);
});

Given("a receipt candidate {string} of {int} THB yearly renewing {string}", function (
  this: VehicleWorld, name: string, amount: number, renewal: string,
) {
  this.candidate = { name, amountInMinorUnits: amount, currency: "THB", cycle: "annual", renewalDate: renewal, billingAccount: null };
});

When("I confirm it without choosing a vehicle", function (this: VehicleWorld) {
  this.confirmation = validateConfirmationFields(this.candidate);
});

When("I confirm it with a renewal type but no vehicle", function (this: VehicleWorld) {
  this.confirmation = validateConfirmationFields({ ...this.candidate, vehicleRenewalType: "compulsory_insurance" });
});

Then("the confirmed bill has no vehicle", function (this: VehicleWorld) {
  assert(this.confirmation?.ok);
  assert.equal(this.confirmation.value.vehicleId, null);
  assert.equal(this.confirmation.value.vehicleRenewalType, null);
});

Then("the confirmation asks for a vehicle", function (this: VehicleWorld) {
  assert(this.confirmation && !this.confirmation.ok);
  assert.equal(this.confirmation.errors.vehicleRenewalType, "Choose a vehicle for this renewal.");
});
