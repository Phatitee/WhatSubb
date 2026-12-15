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
export const maxVariableRecentAmounts = 24;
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
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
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

export function addDays(isoDate: string, days: number): string {
  const [year, month, day] = parseIsoDate(isoDate);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export function addMonths(isoDate: string, months: number): string {
  const [year, month, day] = parseIsoDate(isoDate);
  const totalMonths = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12 + 1;
  const clampedDay = Math.min(day, daysInMonth(targetYear, targetMonth));
  return formatIsoDate(targetYear, targetMonth, clampedDay);
}

export function addYears(isoDate: string, years: number): string {
  return addMonths(isoDate, years * 12);
}

export function daysUntil(today: string, targetDate: string): number {
  const [ty, tm, td] = parseIsoDate(today);
  const [gy, gm, gd] = parseIsoDate(targetDate);
  return Math.round(
    (Date.UTC(gy, gm - 1, gd) - Date.UTC(ty, tm - 1, td)) / 86_400_000,
  );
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
      const recent = bill.variableRecentAmounts?.slice(-3) ?? [];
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

function nextCustomOccurrence(
  dates: readonly CustomDueDate[],
  referenceDate: string,
  inclusive: boolean,
): { date: string; amountInMinorUnits: number } | null {
  if (!dates.length || !isValidIsoDate(referenceDate)) return null;
  const year = Number(referenceDate.slice(0, 4));
  let bestDate: string | null = null;
  const totalsByDate = new Map<string, number>();

  for (const candidateYear of [year, year + 1]) {
    for (const entry of dates) {
      const resolved = resolveCustomDateInYear(candidateYear, entry.month, entry.day);
      const matches = inclusive ? resolved >= referenceDate : resolved > referenceDate;
      if (!matches) continue;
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

export function advanceDueDate(bill: CycleBill, fromDate: string): string | null {
  if (!isValidIsoDate(fromDate)) return null;
  switch (bill.cycle) {
    case "monthly":
    case "variable":
      return addMonths(fromDate, 1);
    case "annual":
      return addYears(fromDate, 1);
    case "weekly":
      return addDays(fromDate, 7);
    case "every_n_months":
      return addMonths(fromDate, bill.cycleInterval ?? 1);
    case "every_n_years":
      return addYears(fromDate, bill.cycleInterval ?? 1);
    case "installments": {
      const total = bill.installmentsTotal ?? 0;
      const paid = bill.installmentsPaid ?? 0;
      if (paid + 1 >= total) return null;
      return addMonths(fromDate, 1);
    }
    case "custom_dates":
      return nextCustomOccurrence(bill.customDates ?? [], fromDate, false)?.date ?? null;
    case "one_time":
      return null;
  }
}

export function getNextDueDate(bill: CycleBill, today: string): string | null {
  if (isBillClosed(bill)) return null;
  if (bill.cycle === "custom_dates") {
    return nextCustomOccurrence(bill.customDates ?? [], today, true)?.date ?? null;
  }
  return bill.nextBillingDate || null;
}

export function getNextDueAmountInMinorUnits(bill: CycleBill, today: string): number {
  if (isBillClosed(bill)) return 0;
  if (bill.cycle === "custom_dates") {
    return nextCustomOccurrence(bill.customDates ?? [], today, true)?.amountInMinorUnits ?? 0;
  }
  if (bill.cycle === "variable") {
    return monthlyAverageMinorUnits(bill);
  }
  return bill.amountInMinorUnits;
}
