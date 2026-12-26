// What-if previews (O-07) and offer comparisons for Feed. Everything here works on a temporary
// copy with integer minor units, per currency: nothing is saved, and a result is an estimate,
// never money already saved.
import type { Bill } from "./bills";
import {
  formatMinorUnits,
  getNextDueDate,
  isBillClosed,
  occurrenceAmountInMinorUnits,
  shiftCalendarDays,
  shiftCalendarMonths,
  addMonthsClamped,
} from "./cycles";
import { monthStart, rangeEntries } from "./dashboard";
import { formatMoney, type Locale } from "./i18n";

type Currency = Bill["currency"];

export type OfferTerms = {
  currency: Currency;
  /** The price after any promotion, per `period`. Null when the source does not state it. */
  ongoingMinor: number | null;
  period: "monthly" | "annual" | null;
  promo: { amountMinor: number; basis: "total" | "per_month"; months: number } | null;
  /** 0 means the source says there is no fee; null means the fee is not known. */
  upfrontMinor: number | null;
  contractMonths: number | null;
  taxIncluded: boolean | null;
};

/** What the user has told us about leaving the current plan. Unknown terms stay unset. */
export type ExitTerms = {
  noticeDays?: number;
  contractEndDate?: string;
  exitFeeMinor?: number;
};

export type MissingFact = "renewal_price" | "billing_period" | "upfront_fees" | "tax" | "same_currency";

type Charge = { date: string; amountInMinorUnits: number };

export type ScenarioOutcome = {
  currency: Currency;
  nextBill: { date: string; amountInMinorUnits: number; overdue: boolean } | null;
  nextCalendarMonth: { month: string; amountInMinorUnits: number } | null;
  next12Months: { from: string; to: string; amountInMinorUnits: number; charges: number } | null;
  months: { month: string; amountInMinorUnits: number }[];
};

export type ScenarioAlternative = ScenarioOutcome & {
  /** First renewal the user can still avoid; null when every renewal in the window is committed. */
  savingsFrom: string | null;
  /** Current cost minus this cost. Negative when it costs more; null when it cannot be compared. */
  savings12Months: number | null;
  commitmentBeyond12Months: number;
  missing: MissingFact[];
};

export type ScenarioPreview = {
  keep: ScenarioOutcome;
  switch: ScenarioAlternative | null;
  stop: ScenarioAlternative;
};

const sum = (charges: readonly Charge[]) => charges.reduce((total, c) => total + c.amountInMinorUnits, 0);

/** Facts the source leaves out. Without the first two there is no total to show. */
function missingTerms(offer: OfferTerms): MissingFact[] {
  const missing: MissingFact[] = [];
  if (offer.ongoingMinor === null) missing.push("renewal_price");
  if (offer.period === null) missing.push("billing_period");
  if (offer.upfrontMinor === null) missing.push("upfront_fees");
  if (offer.taxIncluded === null) missing.push("tax");
  return missing;
}

/** Every charge of an offer that starts on `start`, before `end`. Null without its ongoing price. */
function offerCharges(offer: OfferTerms, start: string, end: string): Charge[] | null {
  const { ongoingMinor, period, promo } = offer;
  if (ongoingMinor === null || period === null) return null;
  const charges: Charge[] = [];
  if (offer.upfrontMinor) charges.push({ date: start, amountInMinorUnits: offer.upfrontMinor });
  const promoMonths = promo?.months ?? 0;
  if (promo?.basis === "total") charges.push({ date: start, amountInMinorUnits: promo.amountMinor });
  if (promo?.basis === "per_month") {
    for (let month = 0; month < promoMonths; month += 1)
      charges.push({ date: addMonthsClamped(start, month), amountInMinorUnits: promo.amountMinor });
  }
  const step = period === "annual" ? 12 : 1;
  for (let month = promoMonths; ; month += step) {
    const date = addMonthsClamped(start, month);
    if (date >= end) break;
    charges.push({ date, amountInMinorUnits: ongoingMinor });
  }
  return charges.filter((c) => c.date < end);
}

function commitmentBeyond(offer: OfferTerms, start: string, windowEnd: string): number {
  if (!offer.contractMonths) return 0;
  const contractEnd = addMonthsClamped(start, offer.contractMonths);
  if (contractEnd <= windowEnd) return 0;
  return sum((offerCharges(offer, start, contractEnd) ?? []).filter((c) => c.date >= windowEnd));
}

function outcome(
  charges: readonly Charge[],
  currency: Currency,
  today: string,
  windowEnd: string,
  overdue: Charge | null,
): ScenarioOutcome {
  const sorted = [...charges].sort((a, b) => a.date.localeCompare(b.date));
  const next = overdue ?? sorted[0] ?? null;
  const nextMonth = shiftCalendarMonths(monthStart(today), 1);
  const inMonth = (month: string) =>
    sum(sorted.filter((c) => c.date.slice(0, 7) === month.slice(0, 7)));
  return {
    currency,
    nextBill: next && { ...next, overdue: next === overdue },
    nextCalendarMonth: { month: nextMonth, amountInMinorUnits: inMonth(nextMonth) },
    next12Months: {
      from: today,
      to: shiftCalendarDays(windowEnd, -1),
      amountInMinorUnits: sum(sorted),
      charges: sorted.length,
    },
    months: Array.from({ length: 13 }, (_, index) => {
      const month = shiftCalendarMonths(monthStart(today), index);
      return { month, amountInMinorUnits: inMonth(month) };
    }),
  };
}

/**
 * Compares keeping a bill, switching it and not renewing it over the 12 months from today. A new
 * plan or a stop starts at the earliest renewal the user can still avoid: paid periods, notice,
 * the remaining contract and nonrefundable fees all stay in the cost, and no refund is assumed.
 */
export function previewScenario(input: {
  bill: Bill;
  today: string;
  terms?: ExitTerms;
  target?: OfferTerms;
}): ScenarioPreview {
  const { today, terms = {}, target } = input;
  const bill: Bill = { ...input.bill };
  const windowEnd = shiftCalendarMonths(today, 12);
  const due = isBillClosed(bill) ? null : getNextDueDate(bill, today);
  const overdue = due && due < today
    ? { date: due, amountInMinorUnits: occurrenceAmountInMinorUnits(bill, due) }
    : null;
  const current: Charge[] = rangeEntries([bill], today, windowEnd).flatMap(({ date, amountInMinorUnits }) =>
    amountInMinorUnits === null ? [] : [{ date, amountInMinorUnits }],
  );

  let earliest = shiftCalendarDays(today, terms.noticeDays ?? 0);
  if (terms.contractEndDate && terms.contractEndDate > earliest) earliest = terms.contractEndDate;
  const savingsFrom = current.find((c) => c.date >= earliest)?.date ?? null;
  const committed = savingsFrom ? current.filter((c) => c.date < savingsFrom) : [...current];
  if (savingsFrom && terms.exitFeeMinor)
    committed.push({ date: savingsFrom, amountInMinorUnits: terms.exitFeeMinor });

  const keep = outcome(current, bill.currency, today, windowEnd, overdue);
  const alternative = (charges: Charge[]): ScenarioAlternative => ({
    ...outcome(charges, bill.currency, today, windowEnd, overdue),
    savingsFrom,
    savings12Months: sum(current) - sum(charges),
    commitmentBeyond12Months: 0,
    missing: [],
  });

  let next: ScenarioAlternative | null = null;
  if (target) {
    const missing = missingTerms(target);
    const added = savingsFrom ? offerCharges(target, savingsFrom, windowEnd) : [];
    if (added === null) {
      next = {
        ...alternative(committed),
        currency: target.currency,
        nextBill: null, nextCalendarMonth: null, next12Months: null, months: [],
        savings12Months: null,
        missing,
      };
    } else if (target.currency !== bill.currency) {
      // Two currencies are shown side by side and never subtracted.
      next = {
        ...outcome(added, target.currency, today, windowEnd, null),
        savingsFrom, savings12Months: null, commitmentBeyond12Months: 0,
        missing: [...missing, "same_currency"],
      };
    } else {
      next = { ...alternative([...committed, ...added]), missing };
    }
    if (savingsFrom) next.commitmentBeyond12Months = commitmentBeyond(target, savingsFrom, windowEnd);
  }

  return { keep, switch: next, stop: alternative(committed) };
}

export type CurrentCost = {
  label: string;
  /** Per month. For another cycle this is the monthly average. */
  amountInMinorUnits: number;
  currency: Currency;
  /** The scheduled cost of the next 12 months when it is not 12 × the monthly amount. */
  next12MonthsMinor?: number;
};

export type OfferComparison = {
  currency: Currency;
  currentMonthly: number;
  current12Months: number;
  /** The ongoing price spread over a month; a label, not an amount that will be charged. */
  monthlyEquivalent: number | null;
  /** Current monthly cost minus the ongoing monthly equivalent. */
  monthlyDifference: number | null;
  offer12Months: number | null;
  difference12Months: number | null;
  commitmentBeyond12Months: number;
  introLabel: string | null;
  missing: MissingFact[];
};

/** Full current cost against the full cost of an offer that starts on `start`. */
export function compareOffer(
  input: {
    current: readonly CurrentCost[];
    offer: OfferTerms;
    start: string;
  },
  locale: Locale = "en",
): OfferComparison {
  const { current, offer, start } = input;
  const windowEnd = shiftCalendarMonths(start, 12);
  const missing = missingTerms(offer);
  const sameCurrency = current.every((item) => item.currency === offer.currency);
  if (!sameCurrency) missing.push("same_currency");
  const currentMonthly = current.reduce((total, item) => total + item.amountInMinorUnits, 0);
  const current12Months = current.reduce(
    (total, item) => total + (item.next12MonthsMinor ?? item.amountInMinorUnits * 12), 0,
  );
  const charges = offerCharges(offer, start, windowEnd);
  const offer12Months = charges && sum(charges);
  const monthlyEquivalent = offer.ongoingMinor === null || offer.period === null
    ? null
    : offer.period === "annual" ? Math.round(offer.ongoingMinor / 12) : offer.ongoingMinor;
  const comparable = sameCurrency && current.length > 0;
  return {
    currency: offer.currency,
    currentMonthly,
    current12Months,
    monthlyEquivalent,
    monthlyDifference: comparable && monthlyEquivalent !== null ? currentMonthly - monthlyEquivalent : null,
    offer12Months,
    difference12Months: comparable && offer12Months !== null ? current12Months - offer12Months : null,
    commitmentBeyond12Months: commitmentBeyond(offer, start, windowEnd),
    introLabel: offer.promo ? introLabel(offer, locale) : null,
    missing,
  };
}

/** "79.00 THB total for 3 months": a promotional total is never shown as a monthly price. */
export function introLabel(
  { promo, currency }: Pick<OfferTerms, "promo" | "currency">,
  locale: Locale = "en",
): string | null {
  if (!promo) return null;
  if (locale === "th") {
    const price = formatMoney(promo.amountMinor, currency, "th");
    return promo.basis === "total"
      ? `รวม ${price} สำหรับ ${promo.months} เดือน`
      : `${price} ต่อเดือน นาน ${promo.months} เดือน`;
  }
  const months = `${promo.months} ${promo.months === 1 ? "month" : "months"}`;
  const price = formatMinorUnits(promo.amountMinor, currency);
  return promo.basis === "total" ? `${price} total for ${months}` : `${price} per month for ${months}`;
}
