import { describe, expect, it } from "vitest";
import type { Bill } from "../../lib/bills";
import { compareOffer, previewScenario, type OfferTerms } from "../../lib/scenario";

// O-07 and offer comparison. Synthetic amounts in satang; expected values are written by hand
// from the approved plan. Rows 5–14 and 18.
const today = "2026-12-22";
const bill: Bill = {
  id: "bill-1", name: "Streambox", amountInMinorUnits: 45900, currency: "THB", cycle: "monthly",
  nextBillingDate: "2027-01-05", billingAnchorDay: 5, category: "subscription",
};
const plain = (ongoingMinor: number, extra: Partial<OfferTerms> = {}): OfferTerms => ({
  currency: "THB", ongoingMinor, period: "monthly", promo: null, upfrontMinor: 0, contractMonths: null, taxIncluded: true, ...extra,
});

describe("What if (O-07)", () => {
  it("row 5, 9: Keep shows the next bill, the next calendar month and 12 renewals apart", () => {
    const { keep } = previewScenario({ bill, today });
    expect(keep.nextBill).toEqual({ date: "2027-01-05", amountInMinorUnits: 45900, overdue: false });
    expect(keep.nextCalendarMonth).toEqual({ month: "2027-01-01", amountInMinorUnits: 45900 });
    expect(keep.next12Months).toEqual({ from: "2026-12-22", to: "2027-12-21", amountInMinorUnits: 550800, charges: 12 });
  });

  it("row 6: switching to an equivalent 399 plan saves 720 over 12 renewals", () => {
    const { switch: next } = previewScenario({ bill, today, target: plain(39900) });
    expect(next?.next12Months?.amountInMinorUnits).toBe(478800);
    expect(next?.savings12Months).toBe(72000);
    expect(next?.savingsFrom).toBe("2027-01-05");
  });

  it("row 7: stopping before the next renewal avoids 5,508", () => {
    const { stop } = previewScenario({ bill, today });
    expect(stop.next12Months?.amountInMinorUnits).toBe(0);
    expect(stop.savings12Months).toBe(550800);
    expect(stop.savingsFrom).toBe("2027-01-05");
  });

  it("row 8: 30 days of notice keeps the 5 January charge and saves from 5 February", () => {
    const { stop } = previewScenario({ bill, today, terms: { noticeDays: 30 } });
    expect(stop.savingsFrom).toBe("2027-02-05");
    expect(stop.savings12Months).toBe(504900);
    expect(stop.next12Months?.amountInMinorUnits).toBe(45900);
    expect(stop.nextCalendarMonth?.amountInMinorUnits).toBe(45900);
  });

  it("keeps charges until the contract ends and a nonrefundable fee", () => {
    const { stop } = previewScenario({ bill, today, terms: { contractEndDate: "2027-03-31", exitFeeMinor: 50000 } });
    // January, February and March stay due; nine charges are avoidable, less the 500 fee.
    expect(stop.savingsFrom).toBe("2027-04-05");
    expect(stop.next12Months?.amountInMinorUnits).toBe(187700);
    expect(stop.savings12Months).toBe(363100);
  });

  it("an overdue bill stays owed and is not counted as avoidable", () => {
    const late = { ...bill, nextBillingDate: "2026-12-05" };
    const { keep, stop } = previewScenario({ bill: late, today });
    expect(keep.nextBill).toEqual({ date: "2026-12-05", amountInMinorUnits: 45900, overdue: true });
    expect(stop.savingsFrom).toBe("2027-01-05");
  });

  it("a costlier plan stays visible as a negative result", () => {
    expect(previewScenario({ bill, today, target: plain(49900) }).switch?.savings12Months).toBe(-48000);
  });

  it("row 18: another currency shows both totals and no difference", () => {
    const { switch: next } = previewScenario({ bill, today, target: plain(1500, { currency: "USD" }) });
    expect(next?.next12Months?.amountInMinorUnits).toBe(18000);
    expect(next?.savings12Months).toBeNull();
    expect(next?.missing).toContain("same_currency");
  });

  it("does not change the bill it was given", () => {
    const frozen = Object.freeze({ ...bill });
    previewScenario({ bill: frozen, today, target: plain(39900), terms: { noticeDays: 30 } });
    expect(frozen).toEqual(bill);
  });
});

describe("Offer comparison", () => {
  const monthly = (label: string, amountInMinorUnits: number) => ({ label, amountInMinorUnits, currency: "THB" as const });

  it("row 10: 699 + 169 against a 799 bundle saves 69 monthly before extra fees", () => {
    const result = compareOffer({
      current: [monthly("Home internet", 69900), monthly("Streambox", 16900)], offer: plain(79900, { upfrontMinor: null }), start: today,
    });
    expect(result.monthlyDifference).toBe(6900);
    expect(result.missing).toEqual(["upfront_fees"]);
    expect(result.difference12Months).toBe(82800);
  });

  it("row 12: 79 in total for three months, then 149, costs 1,420 over 12 months", () => {
    const offer = plain(14900, { promo: { amountMinor: 7900, basis: "total", months: 3 } });
    const result = compareOffer({ current: [monthly("Tunely", 14900)], offer, start: today });
    expect(result.offer12Months).toBe(142000);
    expect(result.monthlyEquivalent).toBe(14900);
    expect(result.introLabel).toBe("79.00 THB total for 3 months");
  });

  it("a monthly promotional price is charged every promotional month", () => {
    const offer = plain(14900, { promo: { amountMinor: 7900, basis: "per_month", months: 3 } });
    // 3 × 79 + 9 × 149
    expect(compareOffer({ current: [], offer, start: today }).offer12Months).toBe(157800);
  });

  it("row 13: an annual prepayment lands in the month it is due, with a labelled equivalent", () => {
    const annual: Bill = { ...bill, amountInMinorUnits: 159000, cycle: "annual", nextBillingDate: "2027-03-10", billingAnchorDay: 10 };
    const { keep } = previewScenario({ bill: annual, today });
    expect(keep.nextCalendarMonth?.amountInMinorUnits).toBe(0);
    expect(keep.months.find((m) => m.month === "2027-03-01")?.amountInMinorUnits).toBe(159000);
    expect(compareOffer({ current: [], offer: plain(159000, { period: "annual" }), start: today }).monthlyEquivalent).toBe(13250);
  });

  it("row 14: a 24-month contract shows 9,588 in the window and 9,588 beyond it", () => {
    const result = compareOffer({ current: [], offer: plain(79900, { contractMonths: 24 }), start: today });
    expect(result.offer12Months).toBe(958800);
    expect(result.commitmentBeyond12Months).toBe(958800);
  });

  it("without the price after the promotion there is no total", () => {
    const offer = plain(0, { ongoingMinor: null, promo: { amountMinor: 7900, basis: "total", months: 3 } });
    const result = compareOffer({ current: [monthly("Tunely", 14900)], offer, start: today });
    expect(result.offer12Months).toBeNull();
    expect(result.difference12Months).toBeNull();
    expect(result.missing).toContain("renewal_price");
  });

  it("counts upfront fees in the 12-month cost", () => {
    const result = compareOffer({ current: [monthly("Home internet", 89900)], offer: plain(79900, { upfrontMinor: 65000 }), start: today });
    expect(result.difference12Months).toBe(55000);
  });
});
