import assert from "node:assert/strict";
import { Given, Then, When, type IWorld } from "@cucumber/cucumber";
import { parseMinorUnits, type Bill } from "../../lib/bills";
import { formatMinorUnits } from "../../lib/cycles";
import { rangeEntries } from "../../lib/dashboard";
import { crc16, parsePromptPayId, promptPayPayload } from "../../lib/promptpay";
import { planCollections, planShares, shareMoney, splitLike, splitSummary, type ShareStatus } from "../../lib/splits";
import type { SplitCollection, SplitShare } from "../../lib/splits-api";

// Rule-level acceptance for splitting a bill. The job, accounts and stored data are checked
// against PostgreSQL in apps/api/test/integration/splits.test.ts.
interface SplitWorld extends IWorld {
  shared: Bill;
  sharedBefore: Bill;
  friends: string[];
  /** Newest first, as the API returns them. */
  periods: SplitCollection[];
  custom: ReturnType<typeof planShares>;
  payload: string;
}

const minor = (amount: string) => {
  const value = parseMinorUnits(amount);
  assert(value !== null, `Not an amount: ${amount}`);
  return value;
};
const period = (world: SplitWorld, dueDate: string) => {
  const found = world.periods.find((item) => item.dueDate === dueDate);
  assert(found, `No period for ${dueDate}`);
  return found;
};
const shareOf = (world: SplitWorld, name: string, dueDate: string): SplitShare => {
  const found = period(world, dueDate).shares.find((share) => share.name === name);
  assert(found, `No share for ${name}`);
  return found;
};
const setStatus = (world: SplitWorld, name: string, dueDate: string, status: ShareStatus) => {
  shareOf(world, name, dueDate).status = status;
};

Given("a shared bill {string} of {string} {word} monthly due {string}", function (
  this: SplitWorld, name: string, amount: string, currency: string, due: string,
) {
  this.shared = {
    id: "shared", name, amountInMinorUnits: minor(amount), currency: currency as Bill["currency"], cycle: "monthly", nextBillingDate: due,
  };
  this.sharedBefore = structuredClone(this.shared);
  this.periods = [];
});

Given("the bill is split equally with {string}", function (this: SplitWorld, names: string) {
  this.friends = names.split(", ");
});

When("the collection job runs on {string}", function (this: SplitWorld, today: string) {
  const { create } = planCollections({
    bill: this.shared, today, leadDays: 3, startsOn: "2027-01-01",
    collections: this.periods.map(({ dueDate }) => ({ dueDate, paid: false })).reverse(),
  });
  for (const charge of create) {
    const plan = planShares({
      total: charge.amountInMinorUnits, mode: "equal", ownerAmount: null,
      members: this.friends.map((id) => ({ id, amountInMinorUnits: null })), existing: [],
    });
    assert(plan.ok);
    this.periods.unshift({
      id: charge.dueDate, dueDate: charge.dueDate, currency: this.shared.currency,
      amountInMinorUnits: charge.amountInMinorUnits, ownerAmountInMinorUnits: plan.owner,
      thbAmountInMinorUnits: null, thbOwnerAmountInMinorUnits: null,
      shares: plan.shares.map((share) => ({
        ...share, id: `${charge.dueDate}-${share.memberId}`, name: share.memberId, thbAmountInMinorUnits: null,
      })),
    });
  }
});

When("the owner enters {string} for themself and {string} for one friend", function (this: SplitWorld, owner: string, friend: string) {
  this.custom = planShares({
    total: this.shared.amountInMinorUnits, mode: "custom", ownerAmount: minor(owner),
    members: [{ id: "Nok", amountInMinorUnits: minor(friend) }], existing: [],
  });
});

When("the bill's price changes to {string}", function (this: SplitWorld, amount: string) {
  this.shared = { ...this.shared, amountInMinorUnits: minor(amount) };
});

When("the owner marks {string} as paid for {string}", function (this: SplitWorld, name: string, due: string) {
  setStatus(this, name, due, "paid");
});

When("the owner skips {string} for {string}", function (this: SplitWorld, name: string, due: string) {
  setStatus(this, name, due, "skipped");
});

When("the owner undoes {string} for {string}", function (this: SplitWorld, name: string, due: string) {
  setStatus(this, name, due, "unpaid");
});

When("the owner makes a PromptPay QR for {string} with phone {string}", function (this: SplitWorld, name: string, phone: string) {
  const parsed = parsePromptPayId("phone", phone);
  assert(parsed.ok);
  const share = shareOf(this, name, this.periods[0].dueDate);
  this.payload = promptPayPayload({ kind: "phone", id: parsed.id }, share.amountInMinorUnits);
});

When("the owner enters {string} baht for {string}", function (this: SplitWorld, amount: string, due: string) {
  const collection = period(this, due);
  const baht = splitLike(minor(amount), collection.ownerAmountInMinorUnits, collection.shares.map((s) => s.amountInMinorUnits));
  assert(baht);
  collection.thbAmountInMinorUnits = minor(amount);
  collection.thbOwnerAmountInMinorUnits = baht.owner;
  collection.shares.forEach((share, i) => (share.thbAmountInMinorUnits = baht.friends[i]));
});

Then("the split has {int} period(s)", function (this: SplitWorld, count: number) {
  assert.equal(this.periods.length, count);
});

Then("each friend owes {string} {word} for {string}", function (this: SplitWorld, amount: string, currency: string, due: string) {
  const collection = period(this, due);
  assert.equal(collection.shares.length, this.friends.length);
  for (const share of collection.shares) {
    assert.deepEqual(shareMoney(collection, share), { currency, amountInMinorUnits: minor(amount) });
  }
});

Then("the owner's share for {string} is {string} THB", function (this: SplitWorld, due: string, amount: string) {
  const { ownerAmountInMinorUnits, shares, amountInMinorUnits } = period(this, due);
  assert.equal(ownerAmountInMinorUnits, minor(amount));
  assert.equal(shares.reduce((sum, share) => sum + share.amountInMinorUnits, ownerAmountInMinorUnits), amountInMinorUnits);
});

Then("the custom split is {string}", function (this: SplitWorld, result: string) {
  assert.equal(this.custom.ok ? "saved" : this.custom.reason === "mismatch" ? "rejected" : this.custom.reason, result);
});

Then("the carried balance is {string} THB from {string} only", function (this: SplitWorld, amount: string, name: string) {
  const { carried, carriedTotal } = splitSummary(this.periods);
  assert.deepEqual(carried.map(({ share }) => share.name), [name]);
  assert.deepEqual(carriedTotal, [{ currency: "THB", amountInMinorUnits: minor(amount) }]);
});

Then("the QR asks for {string} baht to {string} with a valid checksum", function (this: SplitWorld, amount: string, recipient: string) {
  assert.match(this.payload, new RegExp(`0113${recipient}5802TH`));
  assert.match(this.payload, new RegExp(`5303764540${amount.length}${amount.replace(".", "\\.")}6304`));
  assert.equal(crc16(this.payload.slice(0, -4)), this.payload.slice(-4));
});

Then("the split shows {string} collected and {string} outstanding", function (this: SplitWorld, collected: string, outstanding: string) {
  const summary = splitSummary(this.periods);
  const sum = (items: { amountInMinorUnits: number }[]) => items.reduce((total, item) => total + item.amountInMinorUnits, 0);
  assert.equal(sum(summary.collected), minor(collected));
  assert.equal(sum(summary.outstanding), minor(outstanding));
});

Then("the bill is still {string} THB", function (this: SplitWorld, amount: string) {
  assert.equal(formatMinorUnits(this.shared.amountInMinorUnits, "THB"), formatMinorUnits(minor(amount), "THB"));
  assert.deepEqual(this.shared, this.sharedBefore);
});

Then("the forecast from {string} to {string} is still {string} THB", function (this: SplitWorld, from: string, to: string, amount: string) {
  const total = rangeEntries([this.shared], from, to).reduce((sum, entry) => sum + (entry.amountInMinorUnits ?? 0), 0);
  assert.equal(total, minor(amount));
});

Then("the PromptPay number {string} is refused as a national ID", function (raw: string) {
  assert.deepEqual(parsePromptPayId("phone", raw), { ok: false, reason: "national_id" });
  assert.deepEqual(parsePromptPayId("ewallet", raw), { ok: false, reason: "national_id" });
});

Then("the PromptPay number {string} is accepted", function (raw: string) {
  assert.deepEqual(parsePromptPayId("phone", raw), { ok: true, id: raw });
});

Then("a QR cannot be made until the owner enters baht", function (this: SplitWorld) {
  const [collection] = this.periods;
  assert.equal(collection.thbAmountInMinorUnits, null);
  assert(collection.shares.every((share) => shareMoney(collection, share).currency !== "THB"));
});
