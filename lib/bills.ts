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
import { isVehicleRenewalType, type VehicleRenewalType } from "./vehicles";

export {
  BILLING_CYCLES,
  addDaysIso,
  addMonthsClamped,
  advanceDueDate,
  customDatesTotalInMinorUnits,
  daysUntil,
  formatMinorUnits,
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
  occurrenceAmountInMinorUnits,
  roundHalfUpMinorUnits,
  type BillingCycle,
  type CustomDueDate,
} from "./cycles";

export const BILL_CATEGORIES = [
  "subscription",
  "vehicle",
  "home_utilities",
  "insurance_health",
  "education",
  "installment",
  "other",
] as const;

export type BillCategory = (typeof BILL_CATEGORIES)[number];

export const DEFAULT_BILL_CATEGORY: BillCategory = "other";

export function isBillCategory(value: unknown): value is BillCategory {
  return (
    typeof value === "string" &&
    (BILL_CATEGORIES as readonly string[]).includes(value)
  );
}

const RESERVED_TLDS = new Set([
  "localhost",
  "local",
  "internal",
  "localdomain",
  "home",
  "lan",
  "arpa",
  "invalid",
  "example",
]);

const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SIMPLE_ICON_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function normalizePublicDomain(
  raw: unknown,
  options: { allowTestTld?: boolean } = {},
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!trimmed || trimmed.length > 253) return null;
  if (/[\s/:@#?\\[\]\x00-\x1f\x7f]/.test(trimmed)) return null;
  const labels = trimmed.split(".");
  if (labels.length < 2) return null;
  if (!labels.every((label) => DNS_LABEL_RE.test(label))) return null;
  const tld = labels[labels.length - 1];
  // Reject IPv4 literals (all-numeric TLD) and reserved local-use TLDs
  if (/^\d+$/.test(tld)) return null;
  if (RESERVED_TLDS.has(tld)) return null;
  if (!options.allowTestTld && tld === "test") return null;
  return trimmed;
}

export function isValidLogoRef(
  value: unknown,
  options: { allowTestTld?: boolean } = {},
): value is string {
  if (typeof value !== "string" || value.length > 260) return false;
  if (value.startsWith("si:")) {
    return SIMPLE_ICON_SLUG_RE.test(value.slice(3));
  }
  if (value.startsWith("domain:")) {
    const rawDomain = value.slice(7);
    const normalized = normalizePublicDomain(rawDomain, options);
    return normalized !== null && normalized === rawDomain;
  }
  return false;
}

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
  category?: BillCategory;
  logo?: string | null;
  remindersEnabled?: boolean;
  reminderOffsets?: number[];
  nextBillingDate: string;
  billingAnchorDay?: number;
  trialEndDate?: string;
  cycleInterval?: number;
  installmentsTotal?: number;
  installmentsPaid?: number;
  variableRecentAmounts?: number[];
  customDates?: CustomDueDate[];
  /** Absent for local bills. Only ACTIVE bills count toward totals, forecasts and reminders. */
  status?: "active" | "paused" | "cancelled" | "expired";
  billingAccount?: string | null;
  /** C-10: the vehicle this bill belongs to, if any. Absent for ordinary bills. */
  vehicleId?: string;
  vehicleRenewalType?: VehicleRenewalType;
  /** "home" or the id of one of the user's spaces. Absent for an ordinary or a vehicle bill. */
  space?: string;
  /** C-07: the account's payment method this bill is paid with. Absent when none is set. */
  paymentMethodId?: string;
};

/** Only ACTIVE subscriptions count toward recurring totals, Upcoming Bills and forecasts. */
export function isActiveBill(bill: Pick<Bill, "status">): boolean {
  return bill.status === undefined || bill.status === "active";
}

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

/** Reads typed money as minor units without floating point. Zero is allowed; callers check limits. */
export function parseMinorUnits(raw: string): number | null {
  const typed = raw.trim();
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,2})?$/.test(typed)) return null;
  const [whole, fraction = ""] = typed.replace(/,/g, "").split(".");
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(minor) ? minor : null;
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

  if (bill.category !== undefined && !isBillCategory(bill.category)) {
    return false;
  }

  if (bill.vehicleId !== undefined && (typeof bill.vehicleId !== "string" || !bill.vehicleId)) {
    return false;
  }
  if (
    bill.vehicleRenewalType !== undefined &&
    (!isVehicleRenewalType(bill.vehicleRenewalType) || bill.vehicleId === undefined)
  ) {
    return false;
  }

  if (
    bill.space !== undefined &&
    (typeof bill.space !== "string" || !bill.space || bill.vehicleId !== undefined)
  ) {
    return false;
  }

  if (
    bill.paymentMethodId !== undefined &&
    (typeof bill.paymentMethodId !== "string" || !bill.paymentMethodId)
  ) {
    return false;
  }

  if (bill.logo !== undefined && bill.logo !== null && !isValidLogoRef(bill.logo, { allowTestTld: true })) {
    return false;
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
