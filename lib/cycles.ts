export const BILLING_CYCLES = [
  "monthly",
  "annual",
  "weekly",
  "every_n_months",
  "every_n_years",
  "installments",
  "variable",
  "custom_dates",
  "one_time",
] as const;

export type BillingCycle = (typeof BILLING_CYCLES)[number];

export type CustomDueDate = {
  month: number;
  day: number;
  amountInMinorUnits: number;
};

export type CycleBill = {
  amountInMinorUnits: number;
  cycle: BillingCycle;
  nextBillingDate: string;
  billingAnchorDay?: number;
  trialEndDate?: string;
  cycleInterval?: number;
  installmentsTotal?: number;
  installmentsPaid?: number;
  variableRecentAmounts?: number[];
  customDates?: CustomDueDate[];
};

export type Fraction = {
  num: bigint;
  den: bigint;
};

export const maxCycleInterval = 120;
export const maxInstallmentsTotal = 600;
export const maxVariableRecentAmounts = 3;
export const maxCustomDueDates = 36;

export function isBillingCycle(value: unknown): value is BillingCycle {
  return typeof value === "string" && (BILLING_CYCLES as readonly string[]).includes(value);
}

export function maxDayForMonth(month: number): number {
  if (month === 2) return 29;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

export function daysInMonth(year: number, month: number): number {
  const end = new Date(0);
  end.setUTCFullYear(year, month, 0);
  return end.getUTCDate();
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value;
}

function parseIsoDate(isoDate: string): [number, number, number] {
  return [
    Number(isoDate.slice(0, 4)),
    Number(isoDate.slice(5, 7)),
    Number(isoDate.slice(8, 10)),
  ];
}

function formatIsoDate(year: number, month: number, day: number): string {
  return [
    String(year).padStart(4, "0"),
    String(month).padStart(2, "0"),
    String(day).padStart(2, "0"),
  ].join("-");
}

export function daysUntil(today: string, targetDate: string): number {
  return Math.round(
    (Date.parse(targetDate + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86_400_000,
  );
}

export function shiftCalendarDays(isoDate: string, days: number): string {
  const date = new Date(isoDate + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return formatIsoDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

export function shiftCalendarMonths(isoDate: string, months: number): string {
  const [year, month, day] = parseIsoDate(isoDate);
  const monthIndex = year * 12 + month - 1 + months;
  const targetYear = Math.floor(monthIndex / 12);
  const targetMonth = monthIndex - targetYear * 12 + 1;
  return resolveCustomDateInYear(targetYear, targetMonth, day);
}

export function monthsBetween(start: string, end: string): number {
  const [startYear, startMonth] = parseIsoDate(start);
  const [endYear, endMonth] = parseIsoDate(end);
  return (endYear - startYear) * 12 + endMonth - startMonth;
}

export function addDaysIso(isoDate: string, days: number): string {
  const [year, month, day] = parseIsoDate(isoDate);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return formatIsoDate(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
  );
}

export function addMonthsClamped(
  isoDate: string,
  months: number,
  anchorDay: number = parseIsoDate(isoDate)[2],
): string {
  const [year, month] = parseIsoDate(isoDate);
  const zeroBasedMonth = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(zeroBasedMonth / 12);
  const targetMonth = ((zeroBasedMonth % 12) + 12) % 12 + 1;
  const clampedDay = Math.min(anchorDay, daysInMonth(targetYear, targetMonth));
  return formatIsoDate(targetYear, targetMonth, clampedDay);
}

export function shiftOnAnchorDay(
  bill: Pick<CycleBill, "billingAnchorDay">,
  isoDate: string,
  months: number,
): string {
  const [year, month, day] = parseIsoDate(isoDate);
  const anchor = bill.billingAnchorDay;
  const consistent = anchor !== undefined && Math.min(anchor, daysInMonth(year, month)) === day;
  return addMonthsClamped(isoDate, months, consistent ? anchor : day);
}

export function advanceDueDate(
  bill: Pick<
    CycleBill,
    | "cycle"
    | "billingAnchorDay"
    | "cycleInterval"
    | "installmentsTotal"
    | "installmentsPaid"
    | "customDates"
  >,
  scheduledDueDate: string,
): string | null {
  if (!isValidIsoDate(scheduledDueDate)) return null;
  switch (bill.cycle) {
    case "monthly":
    case "variable":
      return shiftOnAnchorDay(bill, scheduledDueDate, 1);
    case "annual":
      return shiftOnAnchorDay(bill, scheduledDueDate, 12);
    case "weekly":
      return addDaysIso(scheduledDueDate, 7);
    case "every_n_months":
      return shiftOnAnchorDay(bill, scheduledDueDate, bill.cycleInterval ?? 1);
    case "every_n_years":
      return shiftOnAnchorDay(bill, scheduledDueDate, 12 * (bill.cycleInterval ?? 1));
    case "installments": {
      const nextPaid = (bill.installmentsPaid ?? 0) + 1;
      if (bill.installmentsTotal !== undefined && nextPaid >= bill.installmentsTotal) {
        return null;
      }
      return shiftOnAnchorDay(bill, scheduledDueDate, 1);
    }
    case "custom_dates":
      return (
        nextCustomOccurrence(bill.customDates ?? [], addDaysIso(scheduledDueDate, 1))
          ?.date ?? null
      );
    case "one_time":
      return null;
  }
}

export function formatMinorUnits(
  amountInMinorUnits: number,
  currency: "THB" | "USD",
): string {
  const negative = amountInMinorUnits < 0;
  const abs = Math.abs(Math.trunc(amountInMinorUnits));
  const major = Math.floor(abs / 100);
  const minor = String(abs % 100).padStart(2, "0");
  const grouped = major.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${grouped}.${minor} ${currency}`;
}

export function resolveCustomDateInYear(year: number, month: number, day: number): string {
  const clampedDay = Math.min(day, daysInMonth(year, month));
  return formatIsoDate(year, month, clampedDay);
}

export function isBillClosed(bill: Pick<CycleBill, "cycle" | "installmentsTotal" | "installmentsPaid">): boolean {
  return (
    bill.cycle === "installments" &&
    bill.installmentsTotal !== undefined &&
    (bill.installmentsPaid ?? 0) >= bill.installmentsTotal
  );
}

export function isEstimatedBill(bill: Pick<CycleBill, "cycle">): boolean {
  return bill.cycle === "variable";
}

export function isInTrial(bill: { trialEndDate?: string }, today: string): boolean {
  return Boolean(bill.trialEndDate && today && today <= bill.trialEndDate);
}

export function customDatesTotalInMinorUnits(dates: readonly CustomDueDate[]): number {
  return dates.reduce((sum, entry) => sum + entry.amountInMinorUnits, 0);
}

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const TWELVE = BigInt(12);
const FIFTY_TWO = BigInt(52);

function gcd(a: bigint, b: bigint): bigint {
  let x = a < ZERO ? -a : a;
  let y = b < ZERO ? -b : b;
  while (y !== ZERO) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === ZERO ? ONE : x;
}

export function addFractions(first: Fraction, second: Fraction): Fraction {
  const num = first.num * second.den + second.num * first.den;
  const den = first.den * second.den;
  const divisor = gcd(num, den);
  return { num: num / divisor, den: den / divisor };
}

export function roundHalfUpMinorUnits(num: bigint, den: bigint): number {
  if (den <= ZERO) throw new RangeError("Denominator must be positive");
  if (num === ZERO) return 0;
  const rounded = (num * TWO + den) / (TWO * den);
  return Number(rounded);
}

export function fractionToMajorUnits(fraction: Fraction): number {
  const whole = fraction.num / fraction.den;
  const rem = fraction.num % fraction.den;
  return (Number(whole) + Number(rem) / Number(fraction.den)) / 100;
}

export function monthlyAverageFraction(bill: CycleBill): Fraction | null {
  switch (bill.cycle) {
    case "monthly":
      return { num: BigInt(bill.amountInMinorUnits), den: ONE };
    case "annual":
      return { num: BigInt(bill.amountInMinorUnits), den: TWELVE };
    case "weekly": {
      const num = BigInt(bill.amountInMinorUnits) * FIFTY_TWO;
      const divisor = gcd(num, TWELVE);
      return { num: num / divisor, den: TWELVE / divisor };
    }
    case "every_n_months": {
      const n = BigInt(bill.cycleInterval ?? 1);
      return { num: BigInt(bill.amountInMinorUnits), den: n };
    }
    case "every_n_years": {
      const n = BigInt(bill.cycleInterval ?? 1);
      return { num: BigInt(bill.amountInMinorUnits), den: TWELVE * n };
    }
    case "installments":
      if (isBillClosed(bill)) return null;
      return { num: BigInt(bill.amountInMinorUnits), den: ONE };
    case "variable": {
      const recent = bill.variableRecentAmounts ?? [];
      if (recent.length > 0) {
        const sum = recent.reduce((acc, value) => acc + BigInt(value), ZERO);
        const den = BigInt(recent.length);
        const divisor = gcd(sum, den);
        return { num: sum / divisor, den: den / divisor };
      }
      return { num: BigInt(bill.amountInMinorUnits), den: ONE };
    }
    case "custom_dates": {
      const sum = BigInt(customDatesTotalInMinorUnits(bill.customDates ?? []));
      const divisor = gcd(sum, TWELVE);
      return { num: sum / divisor, den: TWELVE / divisor };
    }
    case "one_time":
      return null;
  }
}

export function monthlyAverageMinorUnits(bill: CycleBill): number {
  const fraction = monthlyAverageFraction(bill);
  if (!fraction) return 0;
  return roundHalfUpMinorUnits(fraction.num, fraction.den);
}

export function nextCustomOccurrence(
  dates: readonly CustomDueDate[],
  referenceDate: string,
): { date: string; amountInMinorUnits: number } | null {
  if (!dates.length || !isValidIsoDate(referenceDate)) return null;
  const year = Number(referenceDate.slice(0, 4));
  let bestDate: string | null = null;
  const totalsByDate = new Map<string, number>();

  for (const candidateYear of [year, year + 1]) {
    for (const entry of dates) {
      const resolved = resolveCustomDateInYear(candidateYear, entry.month, entry.day);
      if (resolved < referenceDate) continue;
      totalsByDate.set(
        resolved,
        (totalsByDate.get(resolved) ?? 0) + entry.amountInMinorUnits,
      );
      if (bestDate === null || resolved < bestDate) {
        bestDate = resolved;
      }
    }
  }

  if (!bestDate) return null;
  return {
    date: bestDate,
    amountInMinorUnits: totalsByDate.get(bestDate) ?? 0,
  };
}

function customDatesReference(bill: CycleBill, today: string): string {
  if (bill.nextBillingDate) return bill.nextBillingDate;
  return bill.trialEndDate && bill.trialEndDate > today ? bill.trialEndDate : today;
}

export function getNextDueDate(bill: CycleBill, today: string): string | null {
  if (isBillClosed(bill)) return null;
  if (bill.cycle === "custom_dates") {
    return nextCustomOccurrence(bill.customDates ?? [], customDatesReference(bill, today))?.date ?? null;
  }
  if (bill.trialEndDate && bill.nextBillingDate && bill.nextBillingDate < bill.trialEndDate) {
    return null;
  }
  return bill.nextBillingDate || null;
}

export function getNextDueAmountInMinorUnits(bill: CycleBill, today: string): number {
  if (bill.cycle !== "custom_dates") return occurrenceAmountInMinorUnits(bill, today);
  const due = getNextDueDate(bill, today);
  return due ? occurrenceAmountInMinorUnits(bill, due) : 0;
}

export function occurrenceAmountInMinorUnits(bill: CycleBill, date: string): number {
  if (isBillClosed(bill)) return 0;
  if (bill.cycle === "custom_dates") {
    return nextCustomOccurrence(bill.customDates ?? [], date)?.amountInMinorUnits ?? 0;
  }
  if (bill.cycle === "variable") {
    return monthlyAverageMinorUnits(bill);
  }
  return bill.amountInMinorUnits;
}
