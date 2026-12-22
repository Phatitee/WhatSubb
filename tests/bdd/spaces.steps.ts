import assert from "node:assert/strict";
import { Given, Then, When, type IWorld } from "@cucumber/cucumber";
import {
  billPlace,
  editDraft,
  emptyDraft,
  resolveDraft,
  type BillDraft,
} from "../../lib/bill-draft";
import { isValidStoredBill, type Bill } from "../../lib/bills";
import { billsInSpace, cleanSpaceName, isReservedSpaceName, type Space } from "../../lib/spaces";
import { isVehicleRenewalType, type VehicleRenewalType } from "../../lib/vehicles";

// Rule-level acceptance for bill spaces. The API checks are in apps/api/test/integration/spaces.test.ts.
interface SpaceWorld extends IWorld {
  draft: BillDraft;
  due: string;
  vehicle: { id: string; name: string; type: VehicleRenewalType } | null;
  spaces: Map<string, string>;
  saved: Bill;
}

function choiceFor(world: SpaceWorld, label: string): string {
  if (label === "Home") return "home";
  if (label === "Vehicle") return "vehicle";
  if (label === "General bill") return "general";
  const id = world.spaces?.get(label);
  assert(id, `No space called ${label}`);
  return id;
}

function group(world: SpaceWorld, label: string): Space {
  if (label === "All Bills") return { kind: "all" };
  if (label === "Vehicles") return { kind: "vehicles" };
  if (label === "Home") return { kind: "home" };
  return { kind: "custom", spaceId: choiceFor(world, label) };
}

Given("my own space {string}", function (this: SpaceWorld, name: string) {
  this.spaces = new Map([[name, "11111111-1111-4111-8111-111111111111"]]);
});

Given("a draft named {string} of {int} THB monthly due {string}", function (
  this: SpaceWorld, name: string, amount: number, due: string,
) {
  this.draft = editDraft(emptyDraft(), { name, amount: (amount / 100).toFixed(2) });
  this.due = due;
});

Given("the draft has vehicle {string} with renewal type {string}", function (this: SpaceWorld, name: string, type: string) {
  assert(isVehicleRenewalType(type));
  this.vehicle = { id: "22222222-2222-4222-8222-222222222222", name, type };
});

When("I save the draft with bill type {string}", function (this: SpaceWorld, label: string) {
  const choice = choiceFor(this, label);
  const fields = resolveDraft(this.draft, {
    choice,
    vehicleName: this.vehicle?.name ?? "",
    renewalType: this.vehicle?.type ?? "",
  });
  this.saved = {
    id: "saved",
    name: fields.name,
    amountInMinorUnits: Math.round(Number(fields.amount) * 100),
    currency: fields.currency,
    cycle: fields.cycle,
    category: fields.category,
    nextBillingDate: this.due,
    ...billPlace(choice, this.vehicle?.id ?? "", this.vehicle?.type ?? ""),
  };
  assert.equal(isValidStoredBill(this.saved), true);
});

Then("the saved bill is named {string}", function (this: SpaceWorld, name: string) {
  assert.equal(this.saved.name, name);
});

Then("the saved bill shows once in {string}", function (this: SpaceWorld, label: string) {
  assert.deepEqual(billsInSpace([this.saved], group(this, label)).map((b) => b.id), ["saved"]);
});

Then("the saved bill is absent from {string}", function (this: SpaceWorld, label: string) {
  assert.deepEqual(billsInSpace([this.saved], group(this, label)), []);
});

Then("the space name {string} is reserved", function (name: string) {
  assert.equal(isReservedSpaceName(cleanSpaceName(name) ?? ""), true);
});

Then("the space name {string} is allowed", function (name: string) {
  assert.equal(isReservedSpaceName(cleanSpaceName(name) ?? ""), false);
});
