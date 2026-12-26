import { isValidIsoDate } from "../cycles";

export const LOCALES = ["en", "th"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

const INTL_LOCALE: Record<Locale, string> = {
  en: "en-GB",
  th: "th-TH-u-ca-buddhist-nu-latn",
};

const NUMBER_LOCALE: Record<Locale, string> = {
  en: "en-US",
  th: "en-US",
};

const DEFAULT_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
};

const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();
const numberFormatterCache = new Map<string, Intl.NumberFormat>();

function getDateFormatter(
  locale: Locale,
  options: Intl.DateTimeFormatOptions,
  timeZone: string,
): Intl.DateTimeFormat {
  const key = `${locale}|${timeZone}|${JSON.stringify(options)}`;
  let cached = dateFormatterCache.get(key);
  if (!cached) {
    cached = new Intl.DateTimeFormat(INTL_LOCALE[locale], {
      ...options,
      timeZone,
    });
    dateFormatterCache.set(key, cached);
  }
  return cached;
}

function getNumberFormatter(
  locale: Locale,
  options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  const key = `${locale}|${options ? JSON.stringify(options) : ""}`;
  let cached = numberFormatterCache.get(key);
  if (!cached) {
    cached = new Intl.NumberFormat(NUMBER_LOCALE[locale], options);
    numberFormatterCache.set(key, cached);
  }
  return cached;
}

/** BCP 47 tag used with Intl APIs (Buddhist calendar + ASCII 0-9 digits in Thai). */
export function intlLocale(locale: Locale): string {
  return INTL_LOCALE[locale];
}

/** Formats a CE year as Gregorian in English or Buddhist Era (CE + 543) in Thai, using 0-9 digits. */
export function formatYear(ceYear: number, locale: Locale): string {
  const year = Math.trunc(ceYear);
  return String(locale === "th" ? year + 543 : year);
}

/**
 * Formats an ISO calendar date (`YYYY-MM-DD`) in UTC so it never shifts across timezones.
 * Returns `""` for empty or invalid dates. Thai uses Buddhist-era years with 0-9 digits.
 */
export function formatDate(
  isoDate: string,
  locale: Locale,
  options: Intl.DateTimeFormatOptions = DEFAULT_DATE_OPTIONS,
): string {
  if (!isValidIsoDate(isoDate)) return "";
  const date = new Date(isoDate + "T00:00:00Z");
  return getDateFormatter(locale, options, "UTC").format(date);
}

/** Formats an ISO timestamp string in the given IANA time zone (defaults to Asia/Bangkok). */
export function formatDateTime(
  isoTimestamp: string,
  locale: Locale,
  timeZone = "Asia/Bangkok",
  options: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  },
): string {
  if (!isoTimestamp) return "";
  const date = new Date(isoTimestamp);
  if (!Number.isFinite(date.getTime())) return "";
  try {
    return getDateFormatter(locale, options, timeZone).format(date);
  } catch {
    return getDateFormatter(locale, options, "UTC").format(date);
  }
}

/** Formats month + year for an ISO calendar date (`December 2026` / `ธันวาคม 2569`). */
export function formatMonthYear(
  isoDate: string,
  locale: Locale,
  month: "long" | "short" = "long",
): string {
  return formatDate(isoDate, locale, { month, year: "numeric" });
}

/** Formats day + month without year (`27 Dec` / `27 ธ.ค.`). */
export function formatDayMonth(
  isoDate: string,
  locale: Locale,
  month: "long" | "short" = "short",
): string {
  return formatDate(isoDate, locale, { day: "numeric", month });
}

/** Formats the weekday name for an ISO calendar date (`Mon` / `จ` / `วันจันทร์`). */
export function formatWeekday(
  isoDate: string,
  locale: Locale,
  style: "long" | "short" | "narrow" = "short",
): string {
  return formatDate(isoDate, locale, { weekday: style });
}

/** Formats a numeric value using ASCII 0-9 digits in every locale. */
export function formatNumber(
  value: number,
  locale: Locale,
  options?: Intl.NumberFormatOptions,
): string {
  return getNumberFormatter(locale, options).format(value);
}

/**
 * Formats integer minor units (satang / cents) without floating-point drift.
 * Always keeps digits 0-9. Uses "บาท" for THB in Thai, currency code otherwise.
 */
export function formatMoney(
  amountInMinorUnits: number,
  currency: "THB" | "USD",
  locale: Locale,
): string {
  const negative = amountInMinorUnits < 0;
  const abs = Math.abs(Math.trunc(amountInMinorUnits));
  const major = Math.floor(abs / 100);
  const minor = String(abs % 100).padStart(2, "0");
  const grouped = major.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const unit = currency === "THB" && locale === "th" ? "บาท" : currency;
  return `${negative ? "-" : ""}${grouped}.${minor} ${unit}`;
}

/** Formats a major-unit number (e.g. demo or calculator output) using 0-9 digits. */
export function formatMajorMoney(
  amount: number,
  currency: "THB" | "USD",
  locale: Locale,
  decimals = 2,
): string {
  const formatted = getNumberFormatter(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(amount);
  const unit = currency === "THB" && locale === "th" ? "บาท" : currency;
  return `${formatted} ${unit}`;
}
