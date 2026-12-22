import assert from "node:assert/strict";
import { Given, Then, When, type IWorld } from "@cucumber/cucumber";
import type { Bill } from "../../lib/bills";
import { compareBenefits, detectPriceIncrease, evaluateEligibility, type ConfirmedCharge, type EligibilityRule, type FeedProfile } from "../../lib/feed";
import { compareOffer, previewScenario, type OfferTerms, type ScenarioPreview } from "../../lib/scenario";

// Rows 21–24 of the approved Feed plan. The API checks are in apps/api/test/integration/feed.test.ts.
interface FeedWorld extends IWorld {
  bill: Bill;
  before: string;
  charges: ConfirmedCharge[];
  today: string;
  preview: ScenarioPreview;
  benefits: ReturnType<typeof compareBenefits>;
  offer: OfferTerms;
  rule: EligibilityRule;
  profile: FeedProfile;
}

const terms = (ongoingMinor: number, extra: Partial<OfferTerms> = {}): OfferTerms =>
  ({ currency: "THB", ongoingMinor, period: "monthly", promo: null, upfrontMinor: 0, contractMonths: null, taxIncluded: true, ...extra });
const nobody: FeedProfile = {
  country: "TH", mobileProvider: null, internetProvider: null, internetPlan: null, internetMonthlyMinor: null, memberships: [], student: null, priorServices: {},
};
const eligibility = (w: FeedWorld, tracked = true) => evaluateEligibility(w.rule, w.profile, { serviceKey: "streambox", tracked });

Given("I track {string} at {int} THB monthly, next due {string}", function (this: FeedWorld, name: string, amount: number, due: string) {
  this.bill = { id: "bill", name, amountInMinorUnits: amount, currency: "THB", cycle: "monthly", category: "subscription", nextBillingDate: due };
  this.before = JSON.stringify(this.bill);
  this.charges = [];
  this.profile = { ...nobody };
});
Given("I paid {int} THB for the bill due {string}", function (this: FeedWorld, amount: number, due: string) {
  this.charges.push({ id: due, amountInMinorUnits: amount, currency: "THB", dueDate: due, paidOn: due, recordedAt: `${due}T03:00:00Z`, refunded: false });
});
Given("a {string} {string} bundle at {int} THB monthly", function (this: FeedWorld, provider: string, plan: string, amount: number) {
  this.offer = terms(amount);
  this.rule = { country: "TH", newSubscribersOnly: false, studentOnly: false, provider: { kind: "internet", key: provider, plans: [plan] } };
});
Given("an introductory offer of {int} THB for the first {int} months, then {int} THB monthly", function (this: FeedWorld, total: number, months: number, then: number) {
  this.today = "2026-12-22";
  this.offer = terms(then, { promo: { amountMinor: total, basis: "total", months } });
  this.rule = { country: "TH", newSubscribersOnly: true, studentOnly: false, provider: null };
  this.profile = { ...nobody };
});

When("I open Feed on {string}", function (this: FeedWorld, today: string) { this.today = today; });
When("I preview a switch to {int} THB monthly", function (this: FeedWorld, amount: number) {
  this.preview = previewScenario({ bill: this.bill, today: this.today, target: terms(amount) });
});
When("the plan goes from {int} screens to {int} screens", function (this: FeedWorld, from: number, to: number) {
  this.benefits = compareBenefits({ screens: from }, { screens: to });
});
When("I answer that I use {string} {string} at {int} THB a month", function (this: FeedWorld, provider: string, plan: string, amount: number) {
  Object.assign(this.profile, { internetProvider: provider, internetPlan: plan, internetMonthlyMinor: amount });
});

Then("my bill increased by {int} THB", function (this: FeedWorld, delta: number) {
  assert.equal(detectPriceIncrease(this.bill, this.charges)?.deltaMinor, delta);
});
Then("there is no price increase", function (this: FeedWorld) { assert.equal(detectPriceIncrease(this.bill, this.charges), null); });
Then("the change is a downgrade", function (this: FeedWorld) {
  assert.equal(this.benefits.downgrade, true);
  assert.equal(this.benefits.equivalent, false);
});
Then("keeping it costs {int} THB over 12 months", function (this: FeedWorld, total: number) {
  assert.equal(this.preview.keep.next12Months?.amountInMinorUnits, total);
});
Then("switching saves an estimated {int} THB over 12 months", function (this: FeedWorld, saves: number) {
  assert.equal(this.preview.switch?.savings12Months, saves);
});
Then("not renewing avoids an estimated {int} THB over 12 months", function (this: FeedWorld, saves: number) {
  assert.equal(this.preview.stop.savings12Months, saves);
});
Then("my bill has not changed", function (this: FeedWorld) { assert.equal(JSON.stringify(this.bill), this.before); });
Then("the offer needs an answer about {string}", function (this: FeedWorld, question: string) {
  const result = eligibility(this);
  assert.equal(result.outcome, "check");
  assert.equal(result.missing[0], question);
});
Then("I am eligible for the offer", function (this: FeedWorld) { assert.equal(eligibility(this).outcome, "eligible"); });
Then("the offer saves an estimated {int} THB a month", function (this: FeedWorld, saves: number) {
  const current = [
    { label: this.bill.name, amountInMinorUnits: this.bill.amountInMinorUnits, currency: "THB" as const },
    { label: "Home internet", amountInMinorUnits: this.profile.internetMonthlyMinor!, currency: "THB" as const },
  ];
  assert.equal(compareOffer({ current, offer: this.offer, start: this.today }).monthlyDifference, saves);
});
Then("the offer costs {int} THB over 12 months", function (this: FeedWorld, total: number) {
  assert.equal(compareOffer({ current: [], offer: this.offer, start: this.today }).offer12Months, total);
});
Then("its label says the introductory price is a total", function (this: FeedWorld) {
  assert.match(compareOffer({ current: [], offer: this.offer, start: this.today }).introLabel!, /total for 3 months/);
});
Then("someone who already subscribes is not eligible", function (this: FeedWorld) { assert.equal(eligibility(this).outcome, "ineligible"); });
