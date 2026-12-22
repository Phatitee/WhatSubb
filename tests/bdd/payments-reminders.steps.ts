import assert from "node:assert/strict";
import { After, Before, Given, Then, When, type IWorld } from "@cucumber/cucumber";
import type { EmailMessage } from "../../apps/api/src/mail";
import { processDueReminders } from "../../apps/api/src/reminders";
import { call, json, signUp, startApi, stopApi } from "./support/api";

// The real payments and reminder APIs and worker. Only the clock and the email provider are replaced.
interface Bill {
  id: string;
  nextBillingDate: string | null;
}

interface PayerWorld extends IWorld {
  api: Awaited<ReturnType<typeof startApi>>;
  cookie: string;
  ids: Map<string, string>;
  sent: EmailMessage[];
}

Before({ tags: "@payments-reminders", timeout: 120_000 }, async function (this: PayerWorld) {
  this.api = await startApi("2028-01-01T00:00:00Z");
  this.ids = new Map();
  this.sent = [];
});

After({ tags: "@payments-reminders", timeout: 30_000 }, async function (this: PayerWorld) {
  await stopApi(this.api);
});

async function track(world: PayerWorld, name: string, amount: number, due: string, extra: object) {
  const bill = await json<Bill>(
    await call(world.api, "/subscriptions", "POST", {
      name,
      amountInMinorUnits: amount,
      currency: "THB",
      cycle: "monthly",
      nextBillingDate: due,
      nextBillingDateSource: "user-confirmed",
      ...extra,
    }, world.cookie),
    201,
  );
  world.ids.set(name, bill.id);
}

function idOf(world: PayerWorld, name: string): string {
  const id = world.ids.get(name);
  assert(id, `No bill called ${name}`);
  return id;
}

async function load(world: PayerWorld, name: string): Promise<Bill> {
  const bills = await json<Bill[]>(await call(world.api, "/subscriptions", "GET", undefined, world.cookie));
  const bill = bills.find((item) => item.id === idOf(world, name));
  assert(bill);
  return bill;
}

function pay(world: PayerWorld, name: string, body: object) {
  return call(world.api, `/subscriptions/${idOf(world, name)}/payments`, "POST", body, world.cookie);
}

Given("a payer signed in on {string}", async function (this: PayerWorld, today: string) {
  this.api.now = new Date(today + "T00:00:00Z");
  this.cookie = await signUp(this.api, "payer@example.test");
});

Given("the payer tracks {string} of {int} satang monthly due {string}", async function (
  this: PayerWorld, name: string, amount: number, due: string,
) {
  await track(this, name, amount, due, {});
});

Given("the payer tracks {string} of {int} satang due {string} with {int} of {int} instalments paid", async function (
  this: PayerWorld, name: string, amount: number, due: string, paid: number, total: number,
) {
  await track(this, name, amount, due, { cycle: "installments", installmentsPaid: paid, installmentsTotal: total });
});

Given("the payer tracks {string} of {int} satang monthly due {string} with a trial ending {string}", async function (
  this: PayerWorld, name: string, amount: number, due: string, trialEndDate: string,
) {
  await track(this, name, amount, due, { trialEndDate });
});

Given("the payer is reminded about {string} {int}, {int} and {int} days before", async function (
  this: PayerWorld, name: string, first: number, second: number, third: number,
) {
  await json(await call(this.api, `/subscriptions/${idOf(this, name)}/reminders`, "PUT", {
    reminderOffsets: [first, second, third],
  }, this.cookie));
});

When("the payer records {int} satang paid on {string} for the {string} round of {string}", async function (
  this: PayerWorld, amount: number, paidOn: string, dueDate: string, name: string,
) {
  const res = await pay(this, name, { paidOn, amountInMinorUnits: amount, dueDate });
  // 201 records a payment; 200 means this round was already recorded.
  assert([200, 201].includes(res.status), `${res.status}: ${await res.text()}`);
});

When("the payer undoes the last payment of {string}", async function (this: PayerWorld, name: string) {
  await json(await call(this.api, `/subscriptions/${idOf(this, name)}/payments/undo`, "POST", {}, this.cookie));
});

When("the payer turns reminders off for {string}", async function (this: PayerWorld, name: string) {
  await json(await call(this.api, `/subscriptions/${idOf(this, name)}/reminders`, "PUT", {
    remindersEnabled: false,
  }, this.cookie));
});

When("the payer turns reminders off for the whole account", async function (this: PayerWorld) {
  await json(await call(this.api, "/me", "PATCH", { remindersEnabled: false }, this.cookie));
});

When("the reminder worker runs at {string}", async function (this: PayerWorld, at: string) {
  this.api.now = new Date(at);
  this.sent = [];
  await processDueReminders(this.api.pool, async (message) => {
    this.sent.push(message);
  }, this.api.origin, this.api.now);
});

Then("{string} is next due on {string}", async function (this: PayerWorld, name: string, due: string) {
  assert.equal((await load(this, name)).nextBillingDate, due);
});

Then("{string} has no next due date", async function (this: PayerWorld, name: string) {
  assert.equal((await load(this, name)).nextBillingDate, null);
});

Then("another payment for {string} is refused", async function (this: PayerWorld, name: string) {
  const res = await pay(this, name, { paidOn: "2028-01-06", amountInMinorUnits: 100000 });
  assert.equal(res.status, 409);
});

Then("the payment history of {string} is {string}", async function (
  this: PayerWorld, name: string, expected: string,
) {
  const history = await json<{ paidOn: string; amountInMinorUnits: number }[]>(
    await call(this.api, `/subscriptions/${idOf(this, name)}/payments`, "GET", undefined, this.cookie),
  );
  assert.equal(history.map((p) => `${p.paidOn}:${p.amountInMinorUnits}`).join(","), expected);
});

Then("no reminder email is sent", function (this: PayerWorld) {
  assert.deepEqual(this.sent.map((m) => m.subject), []);
});

Then("the reminder emails just sent are for {string}", function (this: PayerWorld, expected: string) {
  const [name, date] = expected.split(" due ");
  assert.equal(this.sent.length, 1, `sent: ${this.sent.map((m) => m.subject).join(" | ")}`);
  assert.equal(this.sent[0].to, "payer@example.test");
  assert(this.sent[0].text.includes(name), this.sent[0].text);
  assert(this.sent[0].text.includes(date), this.sent[0].text);
});

Then("the last reminder email shows {string}", function (this: PayerWorld, amount: string) {
  assert(this.sent[0].text.includes(amount), this.sent[0].text);
});
