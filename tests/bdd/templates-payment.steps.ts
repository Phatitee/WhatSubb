import assert from "node:assert/strict";
import { After, Before, Given, Then, When, type IWorld } from "@cucumber/cucumber";
import { applyTemplate, emptyDraft, resolveDraft, type DraftFields } from "../../lib/bill-draft";
import type { Bill } from "../../lib/bills";
import { forecastMonths } from "../../lib/dashboard";
import { comingByMethod, forecastByMethod } from "../../lib/payment-methods";
import { searchTemplates, toBillTemplate, type CatalogTemplate } from "../../lib/templates";
import { call, json, signUp, startApi, stopApi } from "./support/api";

type SavedBill = { id: string; nextBillingDate: string; paymentMethodId: string | null; version: number };
type SavedMethod = { id: string; version: number };

interface MethodWorld extends IWorld {
  found: CatalogTemplate[];
  fields: DraftFields;
  today: string;
  bills: Bill[];
  api: Awaited<ReturnType<typeof startApi>>;
  cookie: string;
  typed: string;
  answer: Response;
  method: SavedMethod;
  saved: SavedBill;
}

const minor = (amount: string) => Math.round(Number(amount) * 100);

When("I search the templates for {string} in Thai", function (this: MethodWorld, query: string) {
  this.found = searchTemplates(query);
  assert(this.found.length > 0);
});

When("I start a bill from the first template", function (this: MethodWorld) {
  this.fields = resolveDraft(applyTemplate(emptyDraft(), toBillTemplate(this.found[0], "th")), {
    choice: "general", vehicleName: "", renewalType: "",
  });
});

Then("the new bill is named {string} with cycle {string} and category {string}", function (
  this: MethodWorld, name: string, cycle: string, category: string,
) {
  assert.deepEqual([this.fields.name, this.fields.cycle, this.fields.category], [name, cycle, category]);
});

Then("the new bill has no amount", function (this: MethodWorld) {
  assert.equal(this.fields.amount, "");
});

Given("today is {string} for my payment methods", function (this: MethodWorld, today: string) {
  this.today = today;
  this.bills = [];
});

function addBill(world: MethodWorld, amount: string, currency: string, due: string, method?: string) {
  world.bills.push({
    id: String(world.bills.length), name: `Bill ${world.bills.length}`, amountInMinorUnits: minor(amount),
    currency: currency as Bill["currency"], cycle: "monthly", nextBillingDate: due,
    ...(method ? { paymentMethodId: method } : {}),
  });
}

Given(/^a ([\d.]+) (THB|USD) monthly bill due "([^"]+)" paid with "([^"]+)"$/, function (
  this: MethodWorld, amount: string, currency: string, due: string, method: string,
) {
  addBill(this, amount, currency, due, method);
});

Given(/^a ([\d.]+) (THB|USD) monthly bill due "([^"]+)" without a method$/, function (
  this: MethodWorld, amount: string, currency: string, due: string,
) {
  addBill(this, amount, currency, due);
});

Then(/^the next 30 days in (THB|USD) are "([^"]+)" and make ([\d.]+)$/, function (
  this: MethodWorld, currency: Bill["currency"], parts: string, total: string,
) {
  const split = comingByMethod(this.bills, this.today).get(currency)!;
  assert.equal(split.rows.map((r) => `${r.methodId ?? "none"} ${(r.amountInMinorUnits / 100).toFixed(2)}`).join(", "), parts);
  assert.equal(split.total, minor(total));
});

Then("the 12-month forecast by method equals the existing forecast in every month", function (this: MethodWorld) {
  const months = forecastMonths(this.bills, this.today);
  for (const [currency, split] of forecastByMethod(this.bills, this.today)) {
    assert.deepEqual(split.months.map((m) => m.total), months.map((m) => m.totals.get(currency) ?? 0));
  }
});

Before({ tags: "@payment-methods", timeout: 120_000 }, async function (this: MethodWorld) {
  this.api = await startApi("2027-01-10T00:00:00Z");
  this.cookie = await signUp(this.api, "methods@example.test");
});

After({ tags: "@payment-methods", timeout: 30_000 }, async function (this: MethodWorld) {
  await stopApi(this.api);
});

const input = (label: string) => ({ kind: "card", label, issuer: null, last4: null, color: "forest" });

When("I save a payment method called {string}", async function (this: MethodWorld, label: string) {
  this.typed = label;
  this.answer = await call(this.api, "/payment-methods", "POST", input(label), this.cookie);
});

Then("the payment method is refused without repeating what I typed", async function (this: MethodWorld) {
  const text = await this.answer.text();
  assert.equal(this.answer.status, 400);
  assert.equal(text.includes(this.typed), false);
});

Then("I have {int} payment methods", async function (this: MethodWorld, count: number) {
  assert.equal((await json<unknown[]>(await call(this.api, "/payment-methods", "GET", undefined, this.cookie))).length, count);
});

Given("I saved a payment method called {string}", async function (this: MethodWorld, label: string) {
  this.method = await json<SavedMethod>(await call(this.api, "/payment-methods", "POST", input(label), this.cookie), 201);
});

Given("a saved bill paid with that method due {string}", async function (this: MethodWorld, due: string) {
  this.saved = await json<SavedBill>(await call(this.api, "/subscriptions", "POST", {
    name: "Music", amountInMinorUnits: 13900, currency: "THB", cycle: "monthly", nextBillingDate: due,
    nextBillingDateSource: "user-confirmed", paymentMethodId: this.method.id,
  }, this.cookie), 201);
  assert.equal(this.saved.paymentMethodId, this.method.id);
});

When("I delete that payment method", async function (this: MethodWorld) {
  const res = await fetch(`${this.api.base}/payment-methods/${this.method.id}`, {
    method: "DELETE",
    headers: { origin: this.api.origin, cookie: this.cookie, "if-match": `"${this.method.version}"` },
  });
  assert.equal(res.status, 200);
});

Then("the saved bill is still due {string} with no payment method", async function (this: MethodWorld, due: string) {
  const bill = await json<SavedBill>(await call(this.api, `/subscriptions/${this.saved.id}`, "GET", undefined, this.cookie));
  assert.deepEqual([bill.nextBillingDate, bill.paymentMethodId], [due, null]);
});
