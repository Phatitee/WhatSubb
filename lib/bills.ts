import {
  BILLING_CYCLES,
  addFractions,
  customDatesTotalInMinorUnits,
  fractionToMajorUnits,
  getNextDueAmountInMinorUnits,
  getNextDueDate,
  isBillClosed,
  isBillingCycle,
  isEstimatedBill,
  isInTrial,
  isValidIsoDate,
  maxCustomDueDates,
  maxCycleInterval,
  maxDayForMonth,
  maxInstallmentsTotal,
  maxVariableRecentAmounts,
  monthlyAverageFraction,
  monthlyAverageMinorUnits,
  roundHalfUpMinorUnits,
  type BillingCycle,
  type CustomDueDate,
  type Fraction,
} from "./cycles";

export {
  BILLING_CYCLES,
  customDatesTotalInMinorUnits,
  daysUntil,
  getNextDueAmountInMinorUnits,
  getNextDueDate,
  isBillClosed,
  isBillingCycle,
  isEstimatedBill,
  isInTrial,
  maxCustomDueDates,
  maxCycleInterval,
  maxDayForMonth,
  maxInstallmentsTotal,
  maxVariableRecentAmounts,
  monthlyAverageMinorUnits,
  roundHalfUpMinorUnits,
  type BillingCycle,
  type CustomDueDate,
} from "./cycles";

export const examples = [
  { slug: "netflix", name: "Netflix", plan: "Standard", amount: 349 },
  { slug: "spotify", name: "Spotify", plan: "Premium Individual", amount: 139 },
  { slug: "youtube", name: "YouTube", plan: "Premium", amount: 179 },
];

export type Bill = {
  id: string;
  name: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  cycle: BillingCycle;
  nextBillingDate: string;
  trialEndDate?: string;
  cycleInterval?: number;
  installmentsTotal?: number;
  installmentsPaid?: number;
  variableRecentAmounts?: number[];
  customDates?: CustomDueDate[];
};

export type UpcomingEntry<T extends Bill = Bill> = {
  bill: T;
  sortDate: string;
  dueDate: string | null;
  amountInMinorUnits: number;
  trialEndDate: string | null;
  inTrial: boolean;
  isEstimate: boolean;
};

export const maxBillAmount = 99_999_999;
export const maxMinorAmount = maxBillAmount * 100;

export function isValidMinorAmount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= maxMinorAmount
  );
}

export function isValidBillingDate(value: string) {
  if (value === "") return true;
  return isValidIsoDate(value);
}

export function isValidCustomDueDate(
  entry: Partial<CustomDueDate> | null | undefined,
): entry is CustomDueDate {
  return (
    entry != null &&
    typeof entry.month === "number" &&
    Number.isSafeInteger(entry.month) &&
    entry.month >= 1 &&
    entry.month <= 12 &&
    typeof entry.day === "number" &&
    Number.isSafeInteger(entry.day) &&
    entry.day >= 1 &&
    entry.day <= maxDayForMonth(entry.month) &&
    isValidMinorAmount(entry.amountInMinorUnits)
  );
}

export function trialEndsAfterBilling(
  bill: Pick<Partial<Bill>, "trialEndDate" | "nextBillingDate">,
): boolean {
  return Boolean(
    bill.trialEndDate &&
      bill.nextBillingDate &&
      bill.trialEndDate > bill.nextBillingDate,
  );
}

export function isValidBill(bill: Partial<Bill> | null | undefined): bill is Bill {
  return isValidStoredBill(bill) && !trialEndsAfterBilling(bill);
}

export function isValidStoredBill(
  bill: Partial<Bill> | null | undefined,
): bill is Bill {
  if (
    bill == null ||
    typeof bill.id !== "string" ||
    typeof bill.name !== "string" ||
    !bill.name.trim() ||
    bill.name.trim().length > 120 ||
    bill.name.includes("\0") ||
    !isValidMinorAmount(bill.amountInMinorUnits) ||
    (bill.currency !== "THB" && bill.currency !== "USD") ||
    !isBillingCycle(bill.cycle) ||
    typeof bill.nextBillingDate !== "string" ||
    !isValidBillingDate(bill.nextBillingDate)
  ) {
    return false;
  }

  const trialEndDate = bill.trialEndDate;
  if (trialEndDate !== undefined) {
    if (typeof trialEndDate !== "string" || !isValidBillingDate(trialEndDate)) {
      return false;
    }
  }

  const hasInterval = bill.cycleInterval !== undefined;
  const hasInstallments =
    bill.installmentsTotal !== undefined || bill.installmentsPaid !== undefined;
  const hasVariable =
    bill.variableRecentAmounts !== undefined &&
    bill.variableRecentAmounts.length > 0;
  const hasCustomDates = bill.customDates !== undefined;

  switch (bill.cycle) {
    case "monthly":
    case "annual":
    case "weekly":
    case "one_time":
      return !hasInterval && !hasInstallments && !hasVariable && !hasCustomDates;
    case "every_n_months":
    case "every_n_years":
      return (
        typeof bill.cycleInterval === "number" &&
        Number.isSafeInteger(bill.cycleInterval) &&
        bill.cycleInterval >= 2 &&
        bill.cycleInterval <= maxCycleInterval &&
        !hasInstallments &&
        !hasVariable &&
        !hasCustomDates
      );
    case "installments":
      return (
        typeof bill.installmentsTotal === "number" &&
        Number.isSafeInteger(bill.installmentsTotal) &&
        bill.installmentsTotal >= 2 &&
        bill.installmentsTotal <= maxInstallmentsTotal &&
        typeof bill.installmentsPaid === "number" &&
        Number.isSafeInteger(bill.installmentsPaid) &&
        bill.installmentsPaid >= 0 &&
        bill.installmentsPaid <= bill.installmentsTotal &&
        !hasInterval &&
        !hasVariable &&
        !hasCustomDates
      );
    case "variable":
      if (hasInterval || hasInstallments || hasCustomDates) return false;
      if (bill.variableRecentAmounts === undefined) return true;
      return (
        Array.isArray(bill.variableRecentAmounts) &&
        bill.variableRecentAmounts.length <= maxVariableRecentAmounts &&
        bill.variableRecentAmounts.every(isValidMinorAmount)
      );
    case "custom_dates": {
      if (hasInterval || hasInstallments || hasVariable) return false;
      if (
        !Array.isArray(bill.customDates) ||
        bill.customDates.length < 1 ||
        bill.customDates.length > maxCustomDueDates ||
        !bill.customDates.every(isValidCustomDueDate)
      ) {
        return false;
      }
      const total = customDatesTotalInMinorUnits(bill.customDates);
      return total === bill.amountInMinorUnits;
    }
  }
}

function monthlyFractionsByCurrency(bills: readonly Bill[]) {
  const fractions = new Map<Bill["currency"], Fraction>();
  for (const bill of bills) {
    const fraction = monthlyAverageFraction(bill);
    if (!fraction) continue;
    const current = fractions.get(bill.currency);
    fractions.set(
      bill.currency,
      current ? addFractions(current, fraction) : fraction,
    );
  }
  return fractions;
}

export function monthlyTotalsByCurrency(bills: readonly Bill[]) {
  const monthlyTotals = new Map<Bill["currency"], number>();
  for (const [currency, fraction] of monthlyFractionsByCurrency(bills)) {
    monthlyTotals.set(currency, fractionToMajorUnits(fraction));
  }
  return monthlyTotals;
}

export function monthlyTotalMinorUnitsByCurrency(bills: readonly Bill[]) {
  const totals = new Map<Bill["currency"], number>();
  for (const [currency, fraction] of monthlyFractionsByCurrency(bills)) {
    totals.set(currency, roundHalfUpMinorUnits(fraction.num, fraction.den));
  }
  return totals;
}

export function getUpcomingEntries<T extends Bill>(
  bills: readonly T[],
  today: string,
): UpcomingEntry<T>[] {
  if (!today) return [];
  const entries: UpcomingEntry<T>[] = [];
  for (const bill of bills) {
    if (isBillClosed(bill)) continue;
    const dueDate = getNextDueDate(bill, today);
    const hasUpcomingDue = Boolean(dueDate && dueDate >= today);
    const inTrial = isInTrial(bill, today);
    if (!hasUpcomingDue && !inTrial) continue;
    const trialEndDate = inTrial ? (bill.trialEndDate ?? null) : null;
    const sortDate =
      trialEndDate && (!hasUpcomingDue || !dueDate || trialEndDate <= dueDate)
        ? trialEndDate
        : (dueDate as string);
    entries.push({
      bill,
      sortDate,
      dueDate: hasUpcomingDue ? dueDate : null,
      amountInMinorUnits: getNextDueAmountInMinorUnits(bill, today),
      trialEndDate,
      inTrial,
      isEstimate: isEstimatedBill(bill),
    });
  }
  return entries.sort((first, second) => first.sortDate.localeCompare(second.sortDate));
}

export function getUpcomingBills<T extends Bill>(bills: readonly T[], today: string): T[] {
  return getUpcomingEntries(bills, today).map((entry) => entry.bill);
}

export function money(amount: number, currency: string) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  }).format(amount);
}
