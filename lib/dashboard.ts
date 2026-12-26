import { DEFAULT_BILL_CATEGORY, type Bill, type BillCategory } from "./bills";
import { formatDate, formatDayMonth, formatWeekday, type Locale } from "./i18n";
import { commonCatalog } from "./i18n/messages/common";
import {
  addFractions,
  daysUntil,
  getNextDueDate,
  isBillClosed,
  isEstimatedBill,
  monthlyAverageFraction,
  monthsBetween,
  nextCustomOccurrence,
  occurrenceAmountInMinorUnits,
  roundHalfUpMinorUnits,
  shiftCalendarDays,
  shiftCalendarMonths,
  shiftOnAnchorDay,
  type Fraction,
} from "./cycles";

export type BillOccurrence<T extends Bill = Bill> = {
  bill: T;
  date: string;
  amountInMinorUnits: number | null;
  trialEnds: boolean;
};

type Currency = Bill["currency"];

export function monthStart(date: string): string {
  return date.slice(0, 7) + "-01";
}

export function weekStart(date: string): string {
  const dayOfWeek = (utcDate(date).getUTCDay() + 6) % 7; // Mon=0..Sun=6
  return shiftCalendarDays(date, -dayOfWeek);
}

export function weekDays(mondayIso: string): string[] {
  return Array.from({ length: 7 }, (_, idx) => shiftCalendarDays(mondayIso, idx));
}

function charge<T extends Bill>(bill: T, date: string): BillOccurrence<T> {
  return {
    bill,
    date,
    amountInMinorUnits: occurrenceAmountInMinorUnits(bill, date),
    trialEnds: date === bill.trialEndDate,
  };
}

function monthInterval(bill: Bill): number {
  switch (bill.cycle) {
    case "annual": return 12;
    case "every_n_months": return bill.cycleInterval ?? 1;
    case "every_n_years": return 12 * (bill.cycleInterval ?? 1);
    default: return 1;
  }
}

function charges<T extends Bill>(bill: T, start: string, end: string): BillOccurrence<T>[] {
  const anchor = getNextDueDate(bill, start);
  if (!anchor || anchor >= end) return [];
  if (bill.cycle === "one_time") return anchor >= start ? [charge(bill, anchor)] : [];

  const result: BillOccurrence<T>[] = [];
  if (bill.cycle === "custom_dates") {
    for (let date: string | null = anchor; date && date < end;) {
      if (date >= start) result.push(charge(bill, date));
      date = nextCustomOccurrence(bill.customDates ?? [], shiftCalendarDays(date, 1))?.date ?? null;
    }
    return result;
  }

  const weekly = bill.cycle === "weekly";
  const interval = weekly ? 7 : monthInterval(bill);
  const distance = weekly ? daysUntil(anchor, start) : monthsBetween(anchor, start);
  const first = Math.max(0, Math.floor(distance / interval));
  const limit = bill.cycle === "installments"
    ? (bill.installmentsTotal ?? 0) - (bill.installmentsPaid ?? 0)
    : Infinity;
  for (let index = first; index < limit; index++) {
    const date = weekly
      ? shiftCalendarDays(anchor, index * interval)
      : shiftOnAnchorDay(bill, anchor, index * interval);
    if (date >= end) break;
    if (date >= start) result.push(charge(bill, date));
  }
  return result;
}

function byDate(x: BillOccurrence, y: BillOccurrence): number {
  return x.date.localeCompare(y.date) || x.bill.name.localeCompare(y.bill.name);
}

function scheduledEntries<T extends Bill>(bill: T, start: string, end: string): BillOccurrence<T>[] {
  if (isBillClosed(bill)) return [];
  const entries = charges(bill, start, end);
  const trial = bill.trialEndDate;
  if (trial && trial >= start && trial < end && !entries.some(({ trialEnds }) => trialEnds)) {
    entries.push({ bill, date: trial, amountInMinorUnits: null, trialEnds: true });
  }
  return entries;
}

export function rangeEntries<T extends Bill>(
  bills: readonly T[],
  start: string,
  endExclusive: string,
): BillOccurrence<T>[] {
  return bills.flatMap((bill) => scheduledEntries(bill, start, endExclusive)).sort(byDate);
}

export function calendarEntries<T extends Bill>(bills: readonly T[], month: string): BillOccurrence<T>[] {
  const end = shiftCalendarMonths(month, 1);
  return rangeEntries(bills, month, end);
}

export function agendaEntries<T extends Bill>(bills: readonly T[], today: string): BillOccurrence<T>[] {
  const end = shiftCalendarDays(today, 30);
  return bills.flatMap((bill) => {
    const entries = scheduledEntries(bill, today, end);
    const due = getNextDueDate(bill, today);
    if (due && due < today) entries.push(charge(bill, due));
    return entries;
  }).sort(byDate);
}

export function forecastMonths(bills: readonly Bill[], today: string) {
  const start = monthStart(today);
  const end = shiftCalendarMonths(start, 12);
  const months = Array.from({ length: 12 }, (_, index) => ({
    month: shiftCalendarMonths(start, index),
    totals: new Map<Currency, number>(),
  }));

  for (const bill of bills) {
    for (const { date, amountInMinorUnits } of charges(bill, today, end)) {
      const { totals } = months[monthsBetween(start, date)];
      totals.set(bill.currency, (totals.get(bill.currency) ?? 0) + (amountInMinorUnits ?? 0));
    }
  }
  return months;
}

export const CATEGORY_LABELS: Record<BillCategory, string> = {
  subscription: "Subscriptions",
  vehicle: "Vehicles",
  home_utilities: "Home & utilities",
  insurance_health: "Insurance & health",
  education: "Education",
  installment: "Installments",
  other: "Other",
};

export function billCategorySlug(bill: Pick<Bill, "category">): BillCategory {
  return bill.category ?? DEFAULT_BILL_CATEGORY;
}

export function billCategoryLabel(category: BillCategory, locale: Locale = "en"): string {
  return locale === "th" ? commonCatalog.th.categories[category] : CATEGORY_LABELS[category];
}

export function billCategory(bill: Pick<Bill, "category">, locale: Locale = "en"): string {
  return billCategoryLabel(billCategorySlug(bill), locale);
}

export function categoryAverages(bills: readonly Bill[], locale: Locale = "en") {
  const fractions = new Map<Currency, Map<string, Fraction>>();
  for (const bill of bills) {
    const fraction = monthlyAverageFraction(bill);
    if (!fraction) continue;
    const category = billCategory(bill, locale);
    const categories = fractions.get(bill.currency) ?? new Map<string, Fraction>();
    const previous = categories.get(category);
    categories.set(category, previous ? addFractions(previous, fraction) : fraction);
    fractions.set(bill.currency, categories);
  }

  return new Map(Array.from(fractions, ([currency, categories]) => [
    currency,
    new Map(Array.from(categories, ([category, { num, den }]) => [category, roundHalfUpMinorUnits(num, den)])),
  ]));
}

export function agendaTotalsByCurrency(entries: readonly BillOccurrence[]): Map<Currency, number> {
  const totals = new Map<Currency, number>();
  for (const entry of entries) {
    if (entry.amountInMinorUnits === null) continue;
    totals.set(
      entry.bill.currency,
      (totals.get(entry.bill.currency) ?? 0) + entry.amountInMinorUnits,
    );
  }
  return totals;
}

const weekdayLong = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long" });
const monthLong = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long" });
const shortDayMonth = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const longDateWithWeekday = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  weekday: "long",
  day: "numeric",
  month: "long",
});

function utcDate(isoDate: string): Date {
  return new Date(isoDate + "T00:00:00Z");
}

function ordinalDay(day: number): string {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${day}th`;
  switch (day % 10) {
    case 1: return `${day}st`;
    case 2: return `${day}nd`;
    case 3: return `${day}rd`;
    default: return `${day}th`;
  }
}

function isOverdueOccurrence(entry: BillOccurrence, today: string): boolean {
  return entry.date < today && entry.date === entry.bill.nextBillingDate;
}

export function humanEntryTiming(
  entry: BillOccurrence,
  today: string,
  locale: Locale = "en",
): string {
  if (locale === "th") {
    if (isOverdueOccurrence(entry, today)) {
      const days = daysUntil(entry.date, today);
      return `เกินกำหนด ${days} วัน`;
    }
    const diff = daysUntil(today, entry.date);
    if (entry.trialEnds && entry.amountInMinorUnits === null) {
      if (diff === 0) return "หมดทดลองใช้วันนี้";
      if (diff === 1) return "หมดทดลองใช้พรุ่งนี้";
      if (diff <= 6) return `หมดทดลองใช้${formatWeekday(entry.date, "th", "long")}`;
      return "สิ้นสุดทดลองใช้";
    }
    if (entry.trialEnds) {
      return diff === 0 ? "หมดทดลองใช้วันนี้ · เก็บเงินรอบแรก" : "สิ้นสุดทดลองใช้ · เก็บเงินรอบแรก";
    }
    const prefix = isEstimatedBill(entry.bill) ? "ประมาณ · " : "";
    if (diff === 0) return `${prefix}ครบกำหนดวันนี้`;
    if (diff === 1) return `${prefix}ครบกำหนดพรุ่งนี้`;
    if (diff <= 6) return `${prefix}ครบกำหนด${formatWeekday(entry.date, "th", "long")}`;
    return `${prefix}อีก ${diff} วัน`;
  }
  if (isOverdueOccurrence(entry, today)) {
    const days = daysUntil(entry.date, today);
    return days === 1 ? "1 day overdue" : `${days} days overdue`;
  }
  const diff = daysUntil(today, entry.date);
  if (entry.trialEnds && entry.amountInMinorUnits === null) {
    if (diff === 0) return "Trial ends today";
    if (diff === 1) return "Trial ends tomorrow";
    if (diff <= 6) return `Trial ends ${weekdayLong.format(utcDate(entry.date))}`;
    return "Trial ends";
  }
  if (entry.trialEnds) {
    return diff === 0 ? "Trial ends today · first charge" : "Trial ends · first charge";
  }
  const prefix = isEstimatedBill(entry.bill) ? "Est. · " : "";
  if (diff === 0) return `${prefix}Due today`;
  if (diff === 1) return `${prefix}Due tomorrow`;
  if (diff <= 6) return `${prefix}Due ${weekdayLong.format(utcDate(entry.date))}`;
  return `${prefix}In ${diff} days`;
}

export function humanDueHeadline(
  entries: readonly BillOccurrence[],
  today: string,
  formatAmount: (minor: number, currency: Currency) => string,
  locale: Locale = "en",
): string {
  if (locale === "th") {
    if (entries.length === 0) return "ช่วงนี้สบายๆ ไม่มีบิลครบกำหนดใน 30 วันข้างหน้า";
    const overdue = entries.filter((entry) => isOverdueOccurrence(entry, today));
    const upcoming = entries.filter((entry) => entry.date >= today);
    const next = upcoming[0];

    const describeUpcoming = (entry: BillOccurrence): string => {
      const diff = daysUntil(today, entry.date);
      if (diff >= 7) {
        const sameMonth = entry.date.slice(0, 7) === today.slice(0, 7);
        const when = sameMonth
          ? `วันที่ ${Number(entry.date.slice(-2))}`
          : formatDayMonth(entry.date, "th");
        return `สัปดาห์นี้ยังไม่มีบิล รอบถัดไปวันที่ ${when}`;
      }
      const when = diff === 0
        ? "วันนี้"
        : diff === 1
          ? "พรุ่งนี้"
          : formatWeekday(entry.date, "th", "long");
      if (entry.trialEnds && entry.amountInMinorUnits === null) {
        return `ช่วงทดลองใช้ ${entry.bill.name} สิ้นสุด${when}`;
      }
      const amount = formatAmount(entry.amountInMinorUnits ?? 0, entry.bill.currency);
      if (entry.trialEnds) {
        return `ช่วงทดลองใช้ ${entry.bill.name} สิ้นสุด${when} (${amount})`;
      }
      return `${entry.bill.name} ตัดยอด ${amount} ${when}`;
    };

    if (overdue.length > 0) {
      const first = overdue[0];
      const lateDays = daysUntil(first.date, today);
      const lateLabel = `เกินกำหนด ${lateDays} วัน`;
      if (next && daysUntil(today, next.date) <= 6) {
        return `${first.bill.name} ${lateLabel} · ${describeUpcoming(next)}`;
      }
      if (overdue.length > 1) {
        return `มีบิลเกินกำหนด ${overdue.length} รายการ — ${first.bill.name} ${lateLabel}`;
      }
      return `${first.bill.name} ${lateLabel}`;
    }

    return next ? describeUpcoming(next) : "ช่วงนี้สบายๆ ไม่มีบิลครบกำหนดใน 30 วันข้างหน้า";
  }

  if (entries.length === 0) return "Quiet stretch — nothing due in the next 30 days.";

  const overdue = entries.filter((entry) => isOverdueOccurrence(entry, today));
  const upcoming = entries.filter((entry) => entry.date >= today);
  const next = upcoming[0];

  const describeUpcoming = (entry: BillOccurrence): string => {
    const diff = daysUntil(today, entry.date);
    if (diff >= 7) {
      const sameMonth = entry.date.slice(0, 7) === today.slice(0, 7);
      const when = sameMonth
        ? `the ${ordinalDay(Number(entry.date.slice(-2)))}`
        : shortDayMonth.format(utcDate(entry.date));
      return `Quiet week — nothing due until ${when}.`;
    }
    const when = diff === 0
      ? "today"
      : diff === 1
        ? "tomorrow"
        : `on ${weekdayLong.format(utcDate(entry.date))}`;
    if (entry.trialEnds && entry.amountInMinorUnits === null) {
      return `${entry.bill.name} trial ends ${when}.`;
    }
    const amount = formatAmount(entry.amountInMinorUnits ?? 0, entry.bill.currency);
    if (entry.trialEnds) {
      return `${entry.bill.name} trial ends ${when} (${amount}).`;
    }
    return `${entry.bill.name} takes ${amount} ${when}.`;
  };

  if (overdue.length > 0) {
    const first = overdue[0];
    const lateDays = daysUntil(first.date, today);
    const lateLabel = lateDays === 1 ? "1 day overdue" : `${lateDays} days overdue`;
    if (next && daysUntil(today, next.date) <= 6) {
      return `${first.bill.name} is ${lateLabel} · ${describeUpcoming(next)}`;
    }
    if (overdue.length > 1) {
      return `${overdue.length} overdue bills — ${first.bill.name} is ${lateLabel}.`;
    }
    return `${first.bill.name} is ${lateLabel}.`;
  }

  return next ? describeUpcoming(next) : "Quiet stretch — nothing due in the next 30 days.";
}

export function humanReceiptLead(
  entry: BillOccurrence,
  today: string,
  formatAmount: (minor: number, currency: Currency) => string,
  locale: Locale = "en",
): string {
  if (locale === "th") {
    const fullWhen = formatDate(entry.date, "th", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    if (isOverdueOccurrence(entry, today)) {
      const lateDays = daysUntil(entry.date, today);
      const ago = lateDays === 1 ? "เมื่อวาน" : `${lateDays} วันที่แล้ว`;
      const amount = entry.amountInMinorUnits !== null
        ? ` (${isEstimatedBill(entry.bill) ? "ประมาณ " : ""}${formatAmount(entry.amountInMinorUnits, entry.bill.currency)})`
        : "";
      return `${entry.bill.name} ครบกำหนดไปตั้งแต่${ago}${amount}`;
    }
    if (entry.trialEnds && entry.amountInMinorUnits === null) {
      return `ช่วงทดลองใช้ ${entry.bill.name} สิ้นสุด${fullWhen}`;
    }
    const amount = formatAmount(entry.amountInMinorUnits ?? 0, entry.bill.currency);
    if (entry.trialEnds) {
      return `ช่วงทดลองใช้ ${entry.bill.name} สิ้นสุด${fullWhen} · เก็บเงินรอบแรก ${amount}`;
    }
    if (isEstimatedBill(entry.bill)) {
      return `${entry.bill.name} คาดว่าประมาณ ${amount} ใน${fullWhen}`;
    }
    return `${entry.bill.name} ตัดยอด ${amount} ใน${fullWhen}`;
  }

  const fullWhen = longDateWithWeekday.format(utcDate(entry.date));
  if (isOverdueOccurrence(entry, today)) {
    const lateDays = daysUntil(entry.date, today);
    const ago = lateDays === 1 ? "yesterday" : `${lateDays} days ago`;
    const amount = entry.amountInMinorUnits !== null
      ? ` (${isEstimatedBill(entry.bill) ? "estimated " : ""}${formatAmount(entry.amountInMinorUnits, entry.bill.currency)})`
      : "";
    return `${entry.bill.name} was due ${ago}${amount}.`;
  }
  if (entry.trialEnds && entry.amountInMinorUnits === null) {
    return `${entry.bill.name} trial ends on ${fullWhen}.`;
  }
  const amount = formatAmount(entry.amountInMinorUnits ?? 0, entry.bill.currency);
  if (entry.trialEnds) {
    return `${entry.bill.name} trial ends on ${fullWhen} — first charge ${amount}.`;
  }
  if (isEstimatedBill(entry.bill)) {
    return `${entry.bill.name} is estimated at ${amount} on ${fullWhen}.`;
  }
  return `${entry.bill.name} takes ${amount} on ${fullWhen}.`;
}

export function forecastPeakSummary(
  months: readonly { month: string; totals: Map<Currency, number> }[],
  currency: Currency,
  formatAmount: (minor: number, currency: Currency) => string,
  locale: Locale = "en",
): { peakIndex: number | null; headline: string } {
  const amounts = months.map(({ totals }) => totals.get(currency) ?? 0);
  const total = amounts.reduce((sum, amount) => sum + amount, 0);
  if (total === 0) {
    return {
      peakIndex: null,
      headline:
        locale === "th"
          ? `ยังไม่มีรายการ${currency === "THB" ? "เงินบาท" : ` ${currency}`}ใน 12 เดือนข้างหน้า`
          : `No scheduled ${currency} charges in the next 12 months.`,
    };
  }
  let peakIndex = 0;
  for (let i = 1; i < amounts.length; i++) {
    if (amounts[i] > amounts[peakIndex]) peakIndex = i;
  }
  const peakAmount = amounts[peakIndex];
  const minAmount = Math.min(...amounts);
  if (peakAmount === minAmount) {
    return {
      peakIndex: null,
      headline:
        locale === "th"
          ? `ยอดคงที่ทุกเดือนที่ ${formatAmount(peakAmount, currency)}`
          : `Steady at ${formatAmount(peakAmount, currency)} every month.`,
    };
  }
  if (locale === "th") {
    const peakMonth = formatDate(months[peakIndex].month, "th", { month: "long" });
    return {
      peakIndex,
      headline: `เดือน${peakMonth}มียอดสูงสุดที่ ${formatAmount(peakAmount, currency)}`,
    };
  }
  const peakMonth = monthLong.format(utcDate(months[peakIndex].month));
  return {
    peakIndex,
    headline: `${peakMonth} is your heaviest month at ${formatAmount(peakAmount, currency)}.`,
  };
}

/** Days shown in Schedule's date strip. */
export const SCHEDULE_STRIP_DAYS = 7;
/** Today's slot in the strip, counted from zero: three days before it and three after. */
export const SCHEDULE_TODAY_SLOT = 3;

/**
 * First date of Schedule's strip. At offset 0 the strip runs from three days before today to
 * three days after, so today is the fourth date whatever the weekday. Each offset step moves the
 * whole strip by seven days.
 */
export function scheduleStripStart(today: string, offset: number): string {
  return shiftCalendarDays(today, offset * SCHEDULE_STRIP_DAYS - SCHEDULE_TODAY_SLOT);
}

/** The seven consecutive dates of Schedule's strip, left to right. */
export function scheduleStripDays(today: string, offset: number): string[] {
  const start = scheduleStripStart(today, offset);
  return Array.from({ length: SCHEDULE_STRIP_DAYS }, (_, idx) => shiftCalendarDays(start, idx));
}

const monthShort = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "short" });
const longDayMonthYear = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "long",
  year: "numeric",
});

/**
 * Labels for a strip from `start` to `end` (both included). `short` fits the header on one row:
 * "24–30 Dec" in one month, "31 Dec–6 Jan" across months. `full` names both dates with their
 * years for assistive technology: "31 December 2026 to 6 January 2027".
 */
export function scheduleRangeLabel(
  start: string,
  end: string,
  locale: Locale = "en",
): { short: string; full: string } {
  const startDay = Number(start.slice(8, 10));
  const endDay = Number(end.slice(8, 10));
  if (locale === "th") {
    const startMonth = formatDate(start, "th", { month: "short" });
    const endMonth = formatDate(end, "th", { month: "short" });
    const short = start.slice(0, 7) === end.slice(0, 7)
      ? `${startDay}–${endDay} ${endMonth}`
      : `${startDay} ${startMonth}–${endDay} ${endMonth}`;
    const fullStart = formatDate(start, "th", { day: "numeric", month: "long", year: "numeric" });
    const fullEnd = formatDate(end, "th", { day: "numeric", month: "long", year: "numeric" });
    return {
      short,
      full: `${fullStart} ถึง ${fullEnd}`,
    };
  }
  const startMonth = monthShort.format(utcDate(start));
  const endMonth = monthShort.format(utcDate(end));
  const short = start.slice(0, 7) === end.slice(0, 7)
    ? `${startDay}–${endDay} ${endMonth}`
    : `${startDay} ${startMonth}–${endDay} ${endMonth}`;
  return {
    short,
    full: `${longDayMonthYear.format(utcDate(start))} to ${longDayMonthYear.format(utcDate(end))}`,
  };
}
