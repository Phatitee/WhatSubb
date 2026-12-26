import { describe, expect, it } from "vitest";
import { advanceDueDate } from "../../lib/cycles";
import {
  candidateGroupKey,
  detectRecurringPattern,
  estimateRenewalDate,
  inferCycleFromDates,
  maskAccount,
  matchEvidenceToSubscriptions,
  missingCandidateFields,
  normalizeMerchantKey,
  paymentEvidenceKey,
  renewalAfterPayment,
  validateConfirmationFields,
  type MatchableSubscription,
} from "../../lib/discovery";

describe("merchant and account keys", () => {
  it("treats a merchant's domain and company names as one service", () => {
    expect(normalizeMerchantKey("NETFLIX.COM")).toBe("netflix");
    expect(normalizeMerchantKey("Netflix, Inc.")).toBe("netflix");
    expect(normalizeMerchantKey("Spotify Family")).toBe("spotifyfamily");
    expect(normalizeMerchantKey(null)).toBe("unknown");
  });

  it("masks billing accounts before they are stored or shown", () => {
    expect(maskAccount("ploy@example.test")).toBe("p***@example.test");
    expect(maskAccount("Visa 4111 1111 1111 4242")).toBe("•••• 4242");
    expect(maskAccount("")).toBeNull();
  });

  it("keeps two billing accounts of the same service in separate groups", () => {
    const first = candidateGroupKey({ merchantKey: "netflix", accountKey: "a@example.test", currency: "THB" });
    const second = candidateGroupKey({ merchantKey: "netflix", accountKey: "b@example.test", currency: "THB" });
    expect(first).not.toBe(second);
  });
});

describe("payment evidence keys", () => {
  it("identifies one charge across a scanned receipt and an email by invoice id", () => {
    const scanned = paymentEvidenceKey({ merchantKey: "netflix", accountKey: "", invoiceRef: "INV-2026-001", paidOn: "2026-12-01", amountInMinorUnits: 14900, currency: "THB" });
    const emailed = paymentEvidenceKey({ merchantKey: "netflix", accountKey: "a@example.test", invoiceRef: "inv 2026 001", paidOn: "2026-12-01", amountInMinorUnits: 14900, currency: "THB" });
    expect(scanned).toBe(emailed);
  });

  it("needs a date and an amount when there is no invoice id", () => {
    expect(paymentEvidenceKey({ merchantKey: "netflix", accountKey: "", invoiceRef: null, paidOn: null, amountInMinorUnits: 14900, currency: "THB" })).toBeNull();
    expect(paymentEvidenceKey({ merchantKey: "netflix", accountKey: "", invoiceRef: null, paidOn: "2026-12-01", amountInMinorUnits: 14900, currency: "THB" }))
      .toBe("day|netflix||THB|14900|2026-12-01");
  });
});

describe("billing cycle inference and renewal estimates", () => {
  it("infers monthly from three monthly receipts", () => {
    expect(inferCycleFromDates(["2026-10-05", "2026-11-05", "2026-12-05"])).toEqual({ cycle: "monthly", cycleInterval: null });
  });

  it("infers yearly and does not guess from a single receipt", () => {
    expect(inferCycleFromDates(["2025-03-01", "2026-03-01"])).toEqual({ cycle: "annual", cycleInterval: null });
    expect(inferCycleFromDates(["2026-12-05"])).toBeNull();
    expect(inferCycleFromDates(["2026-12-01", "2026-12-15"])).toBeNull();
  });

  it("keeps a month-end payment day: 31 Jan renews on 29 Feb in a leap year", () => {
    expect(estimateRenewalDate("2028-01-31", "monthly", null)).toBe("2028-02-29");
    expect(estimateRenewalDate("2027-01-31", "monthly", null)).toBe("2027-02-28");
  });

  it("renews a 29 Feb annual payment on 28 Feb in a non-leap year", () => {
    expect(estimateRenewalDate("2028-02-29", "annual", null)).toBe("2029-02-28");
  });

  it("rolls an old receipt forward so the estimate is not in the past", () => {
    expect(estimateRenewalDate("2026-09-05", "monthly", null, "2026-12-19")).toBe("2027-01-05");
  });
});

describe("recurring payment pattern detection", () => {
  const p = (paidOn: string, amountInMinorUnits: number, currency: "THB" | "USD" = "THB") => ({
    paidOn,
    amountInMinorUnits,
    currency,
  });

  it("detects a regular monthly pattern with the same or nearly the same amount", () => {
    expect(detectRecurringPattern([p("2026-10-05", 29900), p("2026-11-05", 29900), p("2026-12-05", 29900)]))
      .toEqual({ cycle: "monthly", cycleInterval: null });
    expect(detectRecurringPattern([p("2026-10-05", 34900), p("2026-11-05", 35500), p("2026-12-05", 34200)]))
      .toEqual({ cycle: "monthly", cycleInterval: null });
    // Allows one missing month in a 3-payment sequence
    expect(detectRecurringPattern([p("2026-09-05", 29900), p("2026-11-05", 29900), p("2026-12-05", 29900)]))
      .toEqual({ cycle: "monthly", cycleInterval: null });
  });

  it("detects two exact monthly or annual payments and requires three for weekly", () => {
    expect(detectRecurringPattern([p("2026-11-01", 14900), p("2026-12-01", 14900)]))
      .toEqual({ cycle: "monthly", cycleInterval: null });
    expect(detectRecurringPattern([p("2025-11-20", 199000), p("2026-11-20", 199000)]))
      .toEqual({ cycle: "annual", cycleInterval: null });
    expect(detectRecurringPattern([p("2026-12-01", 9900), p("2026-12-08", 9900)])).toBeNull();
    expect(detectRecurringPattern([p("2026-12-01", 9900), p("2026-12-08", 9900), p("2026-12-15", 9900)]))
      .toEqual({ cycle: "weekly", cycleInterval: null });
  });

  it("rejects irregular rides, varying fares, same-day purchases and unknown amounts", () => {
    const grabRides = [
      p("2026-10-01", 16500), p("2026-10-02", 9200), p("2026-10-02", 21000),
      p("2026-10-05", 14500), p("2026-10-09", 8800), p("2026-10-12", 32000),
      p("2026-10-19", 17800), p("2026-10-25", 24000), p("2026-11-03", 18500),
      p("2026-11-15", 15400), p("2026-11-22", 20500), p("2026-12-09", 26000),
    ];
    expect(detectRecurringPattern(grabRides)).toBeNull();
    // Two supermarket trips 30 days apart with different totals
    expect(detectRecurringPattern([p("2026-11-01", 42000), p("2026-12-01", 89000)])).toBeNull();
    // Irregular API top-ups with the same amount
    expect(detectRecurringPattern([p("2026-10-02", 1000, "USD"), p("2026-10-14", 1000, "USD"), p("2026-11-15", 1000, "USD")])).toBeNull();
    // Unknown amounts cannot form a pattern
    expect(detectRecurringPattern([
      { paidOn: "2026-10-05", amountInMinorUnits: null, currency: null },
      { paidOn: "2026-11-05", amountInMinorUnits: null, currency: null },
    ])).toBeNull();
  });
});

describe("renewal date after a payment", () => {
  const monthly = (from: string) => advanceDueDate({ cycle: "monthly" }, from);

  it("never moves the renewal date backward for an older receipt", () => {
    expect(renewalAfterPayment("2027-01-05", "2026-11-05", monthly)).toBe("2027-01-05");
  });

  it("advances past a payment made on the renewal date", () => {
    expect(renewalAfterPayment("2026-12-05", "2026-12-05", monthly)).toBe("2027-01-05");
  });
});

describe("confirmation fields", () => {
  it("requires a name, price, currency and billing cycle", () => {
    const result = validateConfirmationFields({ renewalDateUnknown: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(Object.keys(result.errors).sort()).toEqual(["amountInMinorUnits", "currency", "cycle", "name"]);
  });

  it("asks for a renewal date unless the user marks it unknown", () => {
    const base = { name: "Netflix", amountInMinorUnits: 14900, currency: "THB", cycle: "monthly" };
    expect(validateConfirmationFields(base).ok).toBe(false);
    expect(validateConfirmationFields({ ...base, renewalDateUnknown: true }).ok).toBe(true);
    expect(validateConfirmationFields({ ...base, renewalDate: "2027-01-05" }).ok).toBe(true);
  });

  it("lists the fields a partial result is missing", () => {
    expect(missingCandidateFields({ name: "Netflix", amountInMinorUnits: null, currency: "THB", cycle: null, renewalDate: null }))
      .toEqual(["amountInMinorUnits", "cycle", "renewalDate"]);
  });
});

describe("matching a payment to confirmed subscriptions", () => {
  const sub = (overrides: Partial<MatchableSubscription>): MatchableSubscription => ({
    id: "s1", name: "Netflix", status: "active", amountInMinorUnits: 14900, currency: "THB", cycle: "monthly", accountKey: "a@example.test", ...overrides,
  });

  it("treats the same merchant, account, currency and price as a renewal", () => {
    expect(matchEvidenceToSubscriptions({ merchantKey: "netflix", accountKey: "a@example.test", amountInMinorUnits: 14900, currency: "THB", cycle: "monthly" }, [sub({})]))
      .toEqual({ type: "renewal", subscriptionId: "s1" });
  });

  it("reports a price change from THB 149 to THB 179", () => {
    expect(matchEvidenceToSubscriptions({ merchantKey: "netflix", accountKey: "a@example.test", amountInMinorUnits: 17900, currency: "THB", cycle: "monthly" }, [sub({})]))
      .toEqual({ type: "price_change", subscriptionId: "s1", previousAmountInMinorUnits: 14900 });
  });

  it("does not merge a matching name and price when the account is unknown", () => {
    const outcome = matchEvidenceToSubscriptions({ merchantKey: "netflix", accountKey: "", amountInMinorUnits: 14900, currency: "THB", cycle: "monthly" }, [sub({})]);
    expect(outcome.type).toBe("ambiguous");
  });

  it("keeps another account of the same service separate", () => {
    expect(matchEvidenceToSubscriptions({ merchantKey: "netflix", accountKey: "b@example.test", amountInMinorUnits: 14900, currency: "THB", cycle: "monthly" }, [sub({})]))
      .toEqual({ type: "none" });
  });

  it("never treats a cancelled subscription as a renewal", () => {
    const outcome = matchEvidenceToSubscriptions({ merchantKey: "netflix", accountKey: "a@example.test", amountInMinorUnits: 14900, currency: "THB", cycle: "monthly" }, [sub({ status: "cancelled" })]);
    expect(outcome.type).toBe("ambiguous");
  });
});
