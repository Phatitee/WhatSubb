import { describe, expect, it } from "vitest";
import type { Bill } from "../../lib/bills";
import { agendaEntries, agendaTotalsByCurrency, forecastMonths } from "../../lib/dashboard";
import {
  cleanLast4,
  cleanPaymentText,
  comingByMethod,
  forecastByMethod,
  hasPaymentSecret,
  paymentMethodPayload,
} from "../../lib/payment-methods";

const CARD = "70000000-0000-4000-8000-000000000001";
const CASH = "70000000-0000-4000-8000-000000000002";
const bill = (id: string, amountInMinorUnits: number, extra: Partial<Bill> = {}): Bill => ({
  id, name: id, amountInMinorUnits, currency: "THB", cycle: "monthly", nextBillingDate: "2027-01-15", ...extra,
});

describe("C-07: no card number, expiry or CVV is ever accepted", () => {
  it.each([
    "4111 1111 1111 1111", "4111-1111-1111-1111", "KBank 41111", "๔๑๑๑๑", "４１１１１", "4a1b1c1d1", "Visa 12/28", "exp 1 / 2028", "CVV 123", "cvc:999", "รหัส cvv ๑๒๓",
  ])("refuses %s", (text) => {
    expect(hasPaymentSecret(text)).toBe(true);
    expect(cleanPaymentText(text, 40)).toBeUndefined();
  });

  it.each(["KBank Visa", "Visa 4242", "บัตรกสิกร", "7-Eleven", "เงินสด", "SCB M 24"])("accepts %s", (text) => {
    expect(cleanPaymentText(`  ${text} `, 40)).toBe(text);
  });

  it("takes exactly four last digits, or none", () => {
    expect(cleanLast4("4242")).toBe("4242");
    expect(cleanLast4("0007")).toBe("0007");
    expect(cleanLast4("")).toBeNull();
    expect(cleanLast4(null)).toBeNull();
    for (const bad of ["424", "42424", "4111111111114242", "42a2", "๔๒๔๒", 4242]) expect(cleanLast4(bad)).toBeUndefined();
  });

  it("empty text is no text, and a long one is refused", () => {
    expect(cleanPaymentText("   ", 40)).toBeNull();
    expect(cleanPaymentText("ก".repeat(41), 40)).toBeUndefined();
    expect(cleanPaymentText("a\u0000b", 40)).toBeUndefined();
  });

  it("is sent only when it changed, so an API without it still saves", () => {
    expect(paymentMethodPayload(undefined, undefined)).toEqual({});
    expect(paymentMethodPayload(CARD, CARD)).toEqual({});
    expect(paymentMethodPayload(CARD, null)).toEqual({ paymentMethodId: CARD });
    expect(paymentMethodPayload(undefined, CARD)).toEqual({ paymentMethodId: null });
  });
});

describe("C-26: amounts by payment method", () => {
  const today = "2027-01-10";

  it("the next 30 days: card 349.00, cash 100.00 and no method 50.00 make 499.00", () => {
    const bills = [
      bill("a", 34900, { paymentMethodId: CARD }),
      bill("b", 10000, { paymentMethodId: CASH }),
      bill("c", 5000),
      bill("late", 7700, { cycle: "annual", nextBillingDate: "2027-01-02", paymentMethodId: CARD }),
    ];
    const split = comingByMethod(bills, today).get("THB")!;
    // The overdue charge is not in "due in the next 30 days".
    expect(split.total).toBe(49900);
    expect(split.rows).toEqual([
      { methodId: CARD, amountInMinorUnits: 34900 },
      { methodId: CASH, amountInMinorUnits: 10000 },
      { methodId: null, amountInMinorUnits: 5000 },
    ]);
    const existing = agendaTotalsByCurrency(agendaEntries(bills, today).filter((e) => e.date >= today));
    expect(split.total).toBe(existing.get("THB"));
  });

  it("12 months: a yearly 1,200 on a card and 100 a month without a method make 2,400.00", () => {
    const bills = [
      bill("year", 120000, { cycle: "annual", nextBillingDate: "2027-05-31", paymentMethodId: CARD }),
      bill("month", 10000),
    ];
    const split = forecastByMethod(bills, today).get("THB")!;
    expect(split.total).toBe(240000);
    expect(split.rows).toEqual([
      { methodId: CARD, amountInMinorUnits: 120000 },
      { methodId: null, amountInMinorUnits: 120000 },
    ]);
    expect(split.months[4]).toEqual({
      month: "2027-05-01", total: 130000,
      rows: [{ methodId: CARD, amountInMinorUnits: 120000 }, { methodId: null, amountInMinorUnits: 10000 }],
    });
  });

  it("every month and currency equals the existing forecast, and THB never meets USD", () => {
    const bills = [
      bill("a", 34900, { paymentMethodId: CARD }),
      bill("usd", 2000, { currency: "USD", paymentMethodId: CARD, nextBillingDate: "2027-01-31" }),
      bill("weekly", 9999, { cycle: "weekly", paymentMethodId: CASH }),
      bill("plan", 33333, { cycle: "installments", installmentsTotal: 5, installmentsPaid: 2 }),
      bill("dates", 30001, { cycle: "custom_dates", nextBillingDate: "", customDates: [
        { month: 3, day: 1, amountInMinorUnits: 10001 }, { month: 9, day: 1, amountInMinorUnits: 20000 },
      ] }),
      bill("once", 777, { cycle: "one_time", currency: "USD" }),
    ];
    const split = forecastByMethod(bills, today);
    const months = forecastMonths(bills, today);
    for (const currency of ["THB", "USD"] as const) {
      const own = split.get(currency)!;
      expect(own.months.map((m) => m.total)).toEqual(months.map((m) => m.totals.get(currency) ?? 0));
      for (const m of own.months) expect(m.rows.reduce((sum, r) => sum + r.amountInMinorUnits, 0)).toBe(m.total);
      expect(own.rows.reduce((sum, r) => sum + r.amountInMinorUnits, 0)).toBe(own.total);
    }
    expect(split.get("USD")!.rows).toEqual([
      { methodId: CARD, amountInMinorUnits: 24000 },
      { methodId: null, amountInMinorUnits: 777 },
    ]);
  });

  it("a method that no longer exists counts as no method", () => {
    const split = comingByMethod([bill("a", 100, { paymentMethodId: CARD }), bill("b", 200)], today, new Set([CASH])).get("THB")!;
    expect(split.rows).toEqual([{ methodId: null, amountInMinorUnits: 300 }]);
  });
});
