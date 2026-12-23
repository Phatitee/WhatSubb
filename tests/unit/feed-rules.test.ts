import { describe, expect, it } from "vitest";
import type { Bill } from "../../lib/bills";
import {
  combineSavings,
  compareBenefits,
  detectPriceIncrease,
  evaluateEligibility,
  matchServiceKey,
  offerStatus,
  rankFeed,
  type ConfirmedCharge,
  type EligibilityRule,
  type FeedProfile,
} from "../../lib/feed";
import { feedRunDate } from "../../apps/api/src/feed/config";

// O-08, eligibility and ordering. Rows 1–4, 11, 15–17, 19 and 20 of the approved plan.
const bill: Bill = {
  id: "bill-1", name: "Streambox", amountInMinorUnits: 45900, currency: "THB", cycle: "monthly",
  nextBillingDate: "2027-01-05", billingAnchorDay: 5, category: "subscription",
};
const charge = (id: string, amountInMinorUnits: number, dueDate: string | null, extra: Partial<ConfirmedCharge> = {}): ConfirmedCharge => ({
  id, amountInMinorUnits, currency: "THB", dueDate, paidOn: dueDate ?? "2026-12-05", recordedAt: `${dueDate ?? "2026-12-05"}T03:00:00Z`, refunded: false, ...extra,
});
const november = charge("p1", 41900, "2026-11-05");
const december = charge("p2", 45900, "2026-12-05");

describe("Your bill increased (O-08)", () => {
  it("row 1: 419 then 459 one period later is +40 per period", () => {
    expect(detectPriceIncrease(bill, [november, december])).toEqual({
      paymentId: "p2", oldMinor: 41900, newMinor: 45900, deltaMinor: 4000, currency: "THB",
      oldDate: "2026-11-05", newDate: "2026-12-05",
    });
  });
  it("row 2: 14 days apart is not a full period", () => {
    expect(detectPriceIncrease(bill, [charge("p1", 41900, "2026-11-21"), december])).toBeNull();
  });
  it("row 3: a refund on either side hides the comparison", () => {
    expect(detectPriceIncrease(bill, [november, { ...december, refunded: true }])).toBeNull();
    expect(detectPriceIncrease(bill, [{ ...november, refunded: true }, december])).toBeNull();
  });
  it("row 3: with the last payment undone only one charge is left", () => {
    expect(detectPriceIncrease(bill, [november])).toBeNull();
  });
  it("row 4: another currency, a variable bill and custom dates are never compared", () => {
    expect(detectPriceIncrease(bill, [november, { ...december, amountInMinorUnits: 1500, currency: "USD" }])).toBeNull();
    expect(detectPriceIncrease({ ...bill, cycle: "variable" }, [november, december])).toBeNull();
    expect(detectPriceIncrease({ ...bill, cycle: "custom_dates", customDates: [] }, [november, december])).toBeNull();
  });
  it("skips a charge without a due date, a lower charge and a plan the user changed", () => {
    expect(detectPriceIncrease(bill, [november, december, charge("p3", 49900, null, { recordedAt: "2026-12-20T03:00:00Z" })])).toBeNull();
    expect(detectPriceIncrease(bill, [charge("p1", 49900, "2026-11-05"), december])).toBeNull();
    expect(detectPriceIncrease(bill, [november, december], { planChangedAt: "2026-11-20T00:00:00Z" })).toBeNull();
  });
  it("compares month ends on the anchor day", () => {
    const end: Bill = { ...bill, billingAnchorDay: 31, nextBillingDate: "2027-03-31" };
    expect(detectPriceIncrease(end, [charge("a", 41900, "2027-01-31"), charge("b", 45900, "2027-02-28")])?.deltaMinor).toBe(4000);
  });
});

const rule: EligibilityRule = { country: "TH", newSubscribersOnly: false, studentOnly: false, provider: null };
const profile: FeedProfile = {
  country: "TH", mobileProvider: null, internetProvider: null, internetPlan: null, internetMonthlyMinor: null,
  memberships: [], student: null, priorServices: {},
};

describe("Eligibility", () => {
  it("row 15: a current subscriber is not eligible for a first-time offer", () => {
    expect(evaluateEligibility({ ...rule, newSubscribersOnly: true }, profile, { serviceKey: "tunely", tracked: true }).outcome).toBe("ineligible");
  });
  it("past membership is asked apart from current activity", () => {
    const first = { ...rule, newSubscribersOnly: true };
    expect(evaluateEligibility(first, profile, { serviceKey: "tunely", tracked: false })).toEqual({ outcome: "check", missing: ["prior_membership"], reasons: [] });
    expect(evaluateEligibility(first, { ...profile, priorServices: { tunely: true } }, { serviceKey: "tunely", tracked: false }).outcome).toBe("ineligible");
    expect(evaluateEligibility(first, { ...profile, priorServices: { tunely: false } }, { serviceKey: "tunely", tracked: false }).outcome).toBe("eligible");
  });
  it("row 16: an unknown provider asks, another provider is not eligible", () => {
    const bundle = { ...rule, provider: { kind: "internet" as const, key: "nimbus", plans: ["Home 500"] } };
    expect(evaluateEligibility(bundle, profile, { serviceKey: "streambox", tracked: true })).toEqual({ outcome: "check", missing: ["internet_provider"], reasons: [] });
    expect(evaluateEligibility(bundle, { ...profile, internetProvider: "nimbus" }, { serviceKey: "streambox", tracked: true }).missing).toEqual(["internet_plan"]);
    expect(evaluateEligibility(bundle, { ...profile, internetProvider: "nimbus", internetPlan: "Home 500" }, { serviceKey: "streambox", tracked: true }).outcome).toBe("eligible");
    expect(evaluateEligibility(bundle, { ...profile, internetProvider: "other" }, { serviceKey: "streambox", tracked: true }).outcome).toBe("ineligible");
  });
  it("student status is never assumed, and unknown terms are asked", () => {
    expect(evaluateEligibility({ ...rule, studentOnly: true }, profile, { serviceKey: "tunely", tracked: false }).missing).toEqual(["student"]);
    expect(evaluateEligibility({ ...rule, newSubscribersOnly: null }, profile, { serviceKey: "tunely", tracked: false }).missing).toEqual(["offer_terms"]);
  });
});

describe("Comparing and combining", () => {
  it("row 11: two bundles for the same bill count once", () => {
    expect(combineSavings([
      { id: "a", savesMinor: 6900, replaces: ["net", "bill-1"] },
      { id: "b", savesMinor: 3900, replaces: ["net", "bill-1"] },
    ])).toEqual({ totalMinor: 6900, ids: ["a"] });
  });
  it("adds offers for different bills and picks the best set", () => {
    expect(combineSavings([
      { id: "bundle", savesMinor: 5000, replaces: ["bill-1", "bill-2"] },
      { id: "one", savesMinor: 3000, replaces: ["bill-1"] },
      { id: "two", savesMinor: 2500, replaces: ["bill-2"] },
      { id: "worse", savesMinor: -100, replaces: ["bill-3"] },
    ])).toEqual({ totalMinor: 5500, ids: ["one", "two"] });
  });
  it("row 17: four screens to two is a downgrade, not an equivalent plan", () => {
    const result = compareBenefits({ screens: 4, quality: "4K", ads: false }, { screens: 2, quality: "4K", ads: false });
    expect(result.downgrade).toBe(true);
    expect(result.differences).toEqual([{ key: "screens", from: "4", to: "2", worse: true }]);
    expect(compareBenefits({ screens: 4 }, { screens: 4 })).toEqual({ downgrade: false, equivalent: true, differences: [] });
    expect(compareBenefits({}, { screens: 2 }).equivalent).toBe(false);
  });
  it("row 19: an offer that ended yesterday is expired whatever the job did", () => {
    expect(offerStatus({ validFrom: null, validUntil: "2026-12-31" }, "2026-12-31")).toBe("active");
    expect(offerStatus({ validFrom: null, validUntil: "2026-12-31" }, "2027-01-01")).toBe("expired");
    expect(offerStatus({ validFrom: "2027-01-10", validUntil: null }, "2027-01-01")).toBe("upcoming");
  });
  it("puts dated changes and overlaps before savings, offers and news", () => {
    const item = (id: string, priority: number, date: string | null = null) => ({ id, priority, date, publishedOn: "2026-12-01" });
    expect(rankFeed([item("news", 4), item("offer", 3), item("later", 0, "2027-02-01"), item("overlap", 1), item("soon", 0, "2027-01-01")]).map((i) => i.id))
      .toEqual(["soon", "later", "overlap", "offer", "news"]);
  });
  it("matches a bill to a service by its name, never by its price", () => {
    expect(matchServiceKey({ name: "Streambox Premium", logo: null }, ["streambox", "tunely"])).toBe("streambox");
    expect(matchServiceKey({ name: "YouTube Premium", logo: null }, ["youtubepremium", "netflix"])).toBe("youtubepremium");
    expect(matchServiceKey({ name: "Disney Plus", logo: null }, ["disneyplus"])).toBe("disneyplus");
    expect(matchServiceKey({ name: "My films", logo: "si:netflix" }, ["netflix"])).toBe("netflix");
    expect(matchServiceKey({ name: "Rent", logo: null }, ["netflix"])).toBeNull();
  });
});

describe("Daily run", () => {
  it("row 20: 23:00 UTC on 21 December is the run of 22 December in Bangkok", () => {
    const config = { timeZone: "Asia/Bangkok", runAt: "06:00" };
    expect(feedRunDate(new Date("2026-12-21T23:00:00Z"), config)).toEqual({ date: "2026-12-22", due: true });
    expect(feedRunDate(new Date("2026-12-21T22:59:00Z"), config)).toEqual({ date: "2026-12-22", due: false });
  });
});
