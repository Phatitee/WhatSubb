// Turns one email into payment evidence. The email is untrusted data: this parser reads
// labelled fields only and never acts on anything the text asks for.
import { isValidIsoDate } from "./cycles";
import {
  maskAccount,
  type Currency,
  type DiscoveryCycle,
  type EventKind,
} from "./discovery";
import { isKnownRecurringOnlySender } from "./recurring-senders";

export interface EmailMessageInput {
  id: string;
  /** RFC 5322 From header, for example `Netflix <info@account.netflix.com>`. */
  from: string;
  subject: string;
  /** When the provider received the message, ISO 8601. */
  receivedAt: string;
  /** Plain text body. HTML must be converted to text before parsing. */
  text: string;
}

export interface EmailLineItem {
  lineItemKey: string;
  eventKind: EventKind;
  merchantName: string | null;
  plan: string | null;
  billingAccount: string | null;
  billingAccountMasked: string | null;
  amountInMinorUnits: number | null;
  currency: Currency | null;
  paidOn: string | null;
  invoiceRef: string | null;
  cycle: DiscoveryCycle | null;
  cycleInterval: number | null;
  renewalDate: string | null;
  trialEndDate: string | null;
  /** True when the email carries recurring evidence tied to this charge or comes from a recurring-only service. */
  recurringSignal: boolean;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  "ม.ค.": 1, "ก.พ.": 2, "มี.ค.": 3, "เม.ย.": 4, "พ.ค.": 5, "มิ.ย.": 6, "ก.ค.": 7, "ส.ค.": 8, "ก.ย.": 9, "ต.ค.": 10, "พ.ย.": 11, "ธ.ค.": 12,
  "มกราคม": 1, "กุมภาพันธ์": 2, "มีนาคม": 3, "เมษายน": 4, "พฤษภาคม": 5, "มิถุนายน": 6,
  "กรกฎาคม": 7, "สิงหาคม": 8, "กันยายน": 9, "ตุลาคม": 10, "พฤศจิกายน": 11, "ธันวาคม": 12,
};

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function toIso(year: number, month: number, day: number): string | null {
  const y = year >= 2400 ? year - 543 : year;
  const iso = `${y}-${pad(month)}-${pad(day)}`;
  return isValidIsoDate(iso) ? iso : null;
}

function lookupMonth(raw: string): number | null {
  const trimmed = raw.trim();
  if (/^[A-Za-z]/.test(trimmed)) {
    const low = trimmed.toLowerCase();
    const key = low.startsWith("sept") ? "sept" : low.slice(0, 3);
    return MONTHS[key] ?? null;
  }
  return MONTHS[trimmed] ?? null;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000);
}

const THAI_OR_EN_MONTH = "(?:[A-Za-z]{3,9}\\.?|[ก-๙]{1,3}\\.[ก-๙]{1,2}\\.|[ก-๙]{4,12})";

const SINGLE_DATE_PATTERN =
  /(\d{4}-\d{2}-\d{2}|\b\d{1,2}\/\d{1,2}\/\d{4}\b|\b\d{1,2}-[A-Za-z]{3,9}-\d{4}\b|\b[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}\b|\b\d{1,2}\s+(?:[A-Za-z]{3,9}|[ก-๙]{1,3}\.[ก-๙]{1,2}\.|[ก-๙]{4,12})\s+\d{4}\b)/g;

export type NumericDateOrder = "dmy" | "mdy";

export interface ParseEmailDateOptions {
  /** Preferred order for ambiguous numeric slash dates (both parts <= 12). Omit to disallow guessing. */
  slashOrder?: NumericDateOrder | null;
  /** Disambiguate ambiguous slash dates by choosing the one that fits this predicate. */
  disambiguate?: (dmyIso: string, mdyIso: string) => NumericDateOrder | null;
}

function parseSlashDateWithOptions(
  a: number,
  b: number,
  year: number,
  options?: ParseEmailDateOptions,
): string | null {
  if (a < 1 || b < 1) return null;
  // Buddhist-era years are always Thai day-first.
  if (year >= 2400) return toIso(year, b, a);
  if (a > 12 && b <= 12) return toIso(year, b, a);
  if (b > 12 && a <= 12) return toIso(year, a, b);
  if (a > 12 || b > 12) return null;
  if (a === b) return toIso(year, a, b);

  const dmy = toIso(year, b, a);
  const mdy = toIso(year, a, b);
  if (!dmy) return mdy;
  if (!mdy) return dmy;

  if (options?.disambiguate) {
    const chosen = options.disambiguate(dmy, mdy);
    if (chosen === "dmy") return dmy;
    if (chosen === "mdy") return mdy;
  }
  if (options?.slashOrder === "dmy") return dmy;
  if (options?.slashOrder === "mdy") return mdy;
  return null;
}

export function parseEmailDate(text: string, options?: ParseEmailDateOptions): string | null {
  const iso = text.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return toIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const slash = text.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (slash) {
    // Direct callers with no options keep the historical DMY default; mail parsing passes explicit context.
    const effectiveOptions = options ?? { slashOrder: "dmy" };
    return parseSlashDateWithOptions(Number(slash[1]), Number(slash[2]), Number(slash[3]), effectiveOptions);
  }
  const dmyHyphen = text.match(/\b(\d{1,2})-([A-Za-z]{3,9})-(\d{4})\b/);
  if (dmyHyphen) {
    const month = lookupMonth(dmyHyphen[2]);
    if (month) return toIso(Number(dmyHyphen[3]), month, Number(dmyHyphen[1]));
  }
  const mdy = text.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (mdy) {
    const month = lookupMonth(mdy[1]);
    if (month) return toIso(Number(mdy[3]), month, Number(mdy[2]));
  }
  const dmyText = text.match(/\b(\d{1,2})\s+([A-Za-z]{3,9}|[ก-๙]{1,3}\.[ก-๙]{1,2}\.|[ก-๙]{4,12})\s+(\d{4})\b/);
  if (dmyText) {
    const month = lookupMonth(dmyText[2]);
    if (month) return toIso(Number(dmyText[3]), month, Number(dmyText[1]));
  }
  return null;
}

const SLASH_DATE_GLOBAL = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g;

/** Infers DMY vs MDY from any unambiguous numeric slash date (part > 12 or Buddhist year) in the mail. */
function inferMailSlashDateOrder(subject: string, lines: readonly string[]): NumericDateOrder | null {
  let sawDmy = false;
  let sawMdy = false;
  for (const text of [subject, ...lines]) {
    for (const match of text.matchAll(SLASH_DATE_GLOBAL)) {
      const a = Number(match[1]);
      const b = Number(match[2]);
      const year = Number(match[3]);
      if (year >= 2400 || (a > 12 && b <= 12)) sawDmy = true;
      else if (b > 12 && a <= 12) sawMdy = true;
    }
  }
  if (sawDmy && !sawMdy) return "dmy";
  if (sawMdy && !sawDmy) return "mdy";
  return null;
}

function isThaiOrThbMail(
  from: string,
  subject: string,
  lines: readonly string[],
  currency: Currency | null,
): boolean {
  if (currency === "THB") return true;
  if (/@[a-z0-9.-]+\.th\b/i.test(from)) return true;
  if (/[\u0E00-\u0E7F]/.test(subject)) return true;
  return lines.some((line) => /[\u0E00-\u0E7F]/.test(line));
}

function fitsPaymentReceivedDate(candidate: string, receivedDate: string): boolean {
  const diff = daysBetween(candidate, receivedDate);
  // Receipt arrives on the payment day or shortly after (allowing small timezone offsets).
  return diff >= -2 && diff <= 10;
}

function fitsRenewalCycle(
  anchor: string,
  candidate: string,
  cycle: DiscoveryCycle,
  cycleInterval: number | null,
): boolean {
  const days = daysBetween(anchor, candidate);
  if (days <= 0) return false;
  if (cycle === "weekly") return days >= 5 && days <= 9;
  if (cycle === "monthly") return days >= 25 && days <= 35;
  if (cycle === "annual") return days >= 350 && days <= 380;
  if (cycle === "every_n_months" && cycleInterval) {
    const target = cycleInterval * 30.44;
    return days >= Math.round(target - 8) && days <= Math.round(target + 8);
  }
  if (cycle === "every_n_years" && cycleInterval) {
    const target = cycleInterval * 365.25;
    return days >= Math.round(target - 15) && days <= Math.round(target + 15);
  }
  return false;
}

interface ServicePeriodMatch {
  lineIndex: number;
  start: string;
  end: string;
  days: number;
  cycle: DiscoveryCycle;
  cycleInterval: number | null;
}

function cycleForPeriodDays(days: number): { cycle: DiscoveryCycle; cycleInterval: number | null } | null {
  if (days >= 6 && days <= 8) return { cycle: "weekly", cycleInterval: null };
  if (days >= 27 && days <= 33) return { cycle: "monthly", cycleInterval: null };
  if (days >= 85 && days <= 95) return { cycle: "every_n_months", cycleInterval: 3 };
  if (days >= 175 && days <= 190) return { cycle: "every_n_months", cycleInterval: 6 };
  if (days >= 355 && days <= 376) return { cycle: "annual", cycleInterval: null };
  return null;
}

function buildShortYearRange(
  startMonth: number,
  startDay: number,
  endMonth: number,
  endDay: number,
  endYearRaw: number,
): { start: string; end: string; days: number } | null {
  const endYear = endYearRaw >= 2400 ? endYearRaw - 543 : endYearRaw;
  const startYear =
    startMonth > endMonth || (startMonth === endMonth && startDay > endDay)
      ? endYear - 1
      : endYear;
  const start = toIso(startYear, startMonth, startDay);
  const end = toIso(endYear, endMonth, endDay);
  if (!start || !end || end <= start) return null;
  return { start, end, days: daysBetween(start, end) };
}

const SAME_MONTH_DMY_RANGE =
  /\b(\d{1,2})\s*[-–—]\s*(\d{1,2})\s+([A-Za-z]{3,9}|[ก-๙]{1,3}\.[ก-๙]{1,2}\.|[ก-๙]{4,12})\s+(\d{4})\b/;
const SAME_MONTH_MDY_RANGE =
  /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})\s*[-–—]\s*(\d{1,2}),?\s+(\d{4})\b/;
// Short cross-month / year-end ranges where the year appears once at the end:
// e.g. `Nov 30 – Dec 30, 2026`, `Dec 15 – Jan 15, 2027`, `15 ธ.ค. – 15 ม.ค. 2570`, `30 Nov – 30 Dec 2026`.
const SHORT_MDY_RANGE =
  /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})\s*(?:[-–—]|\bto\b)\s*([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/i;
const SHORT_DMY_RANGE = new RegExp(
  `\\b(\\d{1,2})\\s+(${THAI_OR_EN_MONTH})\\s*(?:[-–—]|\\bto\\b|ถึง)\\s*(\\d{1,2})\\s+(${THAI_OR_EN_MONTH})\\s+(\\d{4})\\b`,
  "i",
);

/** Parses full and short date ranges in English and Thai. */
function parseDateRangeOnLine(
  line: string,
  dateOptions?: ParseEmailDateOptions,
): { start: string; end: string; days: number } | null {
  const matches = [...line.matchAll(SINGLE_DATE_PATTERN)];
  if (matches.length >= 2) {
    for (let i = 0; i < matches.length - 1; i += 1) {
      const first = matches[i];
      const second = matches[i + 1];
      const between = line.slice((first.index ?? 0) + first[0].length, second.index ?? 0).trim();
      if (!/^(?:[-–—]|to|ถึง)$/i.test(between)) continue;
      const start = parseEmailDate(first[0], dateOptions);
      const end = parseEmailDate(second[0], dateOptions);
      if (start && end && end > start) {
        return { start, end, days: daysBetween(start, end) };
      }
      // If both slash dates were ambiguous and no mail order was known, accept an order
      // only when exactly one of DMY vs MDY forms a recognized billing-cycle length.
      if (!start || !end) {
        const dmyStart = parseEmailDate(first[0], { slashOrder: "dmy" });
        const dmyEnd = parseEmailDate(second[0], { slashOrder: "dmy" });
        const mdyStart = parseEmailDate(first[0], { slashOrder: "mdy" });
        const mdyEnd = parseEmailDate(second[0], { slashOrder: "mdy" });
        const dmyDays = dmyStart && dmyEnd && dmyEnd > dmyStart ? daysBetween(dmyStart, dmyEnd) : null;
        const mdyDays = mdyStart && mdyEnd && mdyEnd > mdyStart ? daysBetween(mdyStart, mdyEnd) : null;
        const dmyValid = dmyDays !== null && cycleForPeriodDays(dmyDays) !== null;
        const mdyValid = mdyDays !== null && cycleForPeriodDays(mdyDays) !== null;
        if (dmyValid && !mdyValid && dmyStart && dmyEnd && dmyDays !== null) {
          return { start: dmyStart, end: dmyEnd, days: dmyDays };
        }
        if (mdyValid && !dmyValid && mdyStart && mdyEnd && mdyDays !== null) {
          return { start: mdyStart, end: mdyEnd, days: mdyDays };
        }
      }
    }
  }
  const shortMdy = line.match(SHORT_MDY_RANGE);
  if (shortMdy) {
    const m1 = lookupMonth(shortMdy[1]);
    const m2 = lookupMonth(shortMdy[3]);
    if (m1 && m2) {
      const range = buildShortYearRange(m1, Number(shortMdy[2]), m2, Number(shortMdy[4]), Number(shortMdy[5]));
      if (range) return range;
    }
  }
  const shortDmy = line.match(SHORT_DMY_RANGE);
  if (shortDmy) {
    const m1 = lookupMonth(shortDmy[2]);
    const m2 = lookupMonth(shortDmy[4]);
    if (m1 && m2) {
      const range = buildShortYearRange(m1, Number(shortDmy[1]), m2, Number(shortDmy[3]), Number(shortDmy[5]));
      if (range) return range;
    }
  }
  const sameDmy = line.match(SAME_MONTH_DMY_RANGE);
  if (sameDmy) {
    const month = lookupMonth(sameDmy[3]);
    if (month) {
      const start = toIso(Number(sameDmy[4]), month, Number(sameDmy[1]));
      const end = toIso(Number(sameDmy[4]), month, Number(sameDmy[2]));
      if (start && end && end > start) {
        return { start, end, days: daysBetween(start, end) };
      }
    }
  }
  const sameMdy = line.match(SAME_MONTH_MDY_RANGE);
  if (sameMdy) {
    const month = lookupMonth(sameMdy[1]);
    if (month) {
      const start = toIso(Number(sameMdy[4]), month, Number(sameMdy[2]));
      const end = toIso(Number(sameMdy[4]), month, Number(sameMdy[3]));
      if (start && end && end > start) {
        return { start, end, days: daysBetween(start, end) };
      }
    }
  }
  return null;
}

/** Travel, lodging, rental and event bookings carry date ranges that are NOT billing cycles. */
const TRAVEL_OR_EVENT_CONTEXT =
  /\b(?:check[\s-]?in|check[\s-]?out|hotel|resort|hostel|villa|airbnb|homestay|accommodation|stay\s+dates|per\s+night|\d+\s+nights?|room\s+type|guests?|booking\s+(?:confirmation|reference)|reservation|itinerary|e-?ticket|flight\b|airline|depart(?:ure)?|arrival|boarding|passenger|pnr\b|car\s+rental|vehicle\s+rental|rental\s+period|pick[\s-]?up|picked\s+up|drop[\s-]?off|event\s+date|concert|admission|conference|workshop)\b|เช็คอิน|เช็คเอาท์|เข้าพัก|โรงแรม|ที่พัก|คืนละ|จำนวนคืน|ผู้เข้าพัก|เที่ยวบิน|สายการบิน|ผู้โดยสาร|ตั๋วเครื่องบิน|บัตรเข้าชม|คอนเสิร์ต|เช่ารถ|เช่าอุปกรณ์/i;

const NON_BILLING_RANGE_LINE =
  /\b(?:warranty|guarantee|valid(?:ity)?|expir(?:es|ation|y)|voucher|coupon|gift\s+card)\b|รับประกัน|ใช้ได้ถึง|หมดอายุ|คูปอง/i;

const BILLING_PERIOD_CONTEXT =
  /\b(?:receipt\s+(?:number|no\.?|#)|invoice|qty\b|billing\s+period|service\s+period|subscription|membership|plan\b|auto-?renew)\b|รอบบิล|ค่าบริการ|ใบเสร็จ/i;

function extractServicePeriod(
  subject: string,
  lines: readonly string[],
  dateOptions?: ParseEmailDateOptions,
): ServicePeriodMatch | null {
  const allText = `${subject}\n${lines.join("\n")}`;
  if (TRAVEL_OR_EVENT_CONTEXT.test(allText)) return null;

  const hasBillingContext = BILLING_PERIOD_CONTEXT.test(allText);
  for (let i = 0; i < lines.length; i += 1) {
    if (NON_BILLING_RANGE_LINE.test(lines[i])) continue;
    const range = parseDateRangeOnLine(lines[i], dateOptions);
    if (!range) continue;
    const cycleInfo = cycleForPeriodDays(range.days);
    if (!cycleInfo) continue;
    // A 7-day range requires invoice/billing context so casual one-week date windows don't trigger.
    if (cycleInfo.cycle === "weekly" && !hasBillingContext) continue;
    return {
      lineIndex: i,
      start: range.start,
      end: range.end,
      days: range.days,
      cycle: cycleInfo.cycle,
      cycleInterval: cycleInfo.cycleInterval,
    };
  }
  return null;
}

function parseMinor(raw: string): number | null {
  const [whole, fraction = ""] = raw.replace(/,/g, "").split(".");
  const amount = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

const AMOUNT_TOKEN =
  /(?:THB|฿)\s*([\d,]+(?:\.\d{1,2})?)|([\d,]+(?:\.\d{1,2})?)\s*(?:THB|บาท)|(?:US\$|USD|\$)\s*([\d,]+(?:\.\d{1,2})?)(?:\s*USD\b)?|([\d,]+(?:\.\d{1,2})?)\s*USD\b/gi;

function parseAllAmounts(text: string): { amount: number; currency: Currency }[] {
  const results: { amount: number; currency: Currency }[] = [];
  for (const match of text.matchAll(AMOUNT_TOKEN)) {
    const raw = match[1] ?? match[2] ?? match[3] ?? match[4];
    const currency: Currency = match[1] || match[2] ? "THB" : "USD";
    const amount = parseMinor(raw);
    if (amount !== null) results.push({ amount, currency });
  }
  return results;
}

function parseAmount(text: string): { amount: number; currency: Currency } | null {
  return parseAllAmounts(text)[0] ?? null;
}

function parseCycle(text: string): { cycle: DiscoveryCycle; cycleInterval: number | null } | null {
  const everyMonths = text.match(/(?:every|ทุก)\s*(\d+)\s*(?:months?|เดือน)/i);
  if (everyMonths) return { cycle: "every_n_months", cycleInterval: Number(everyMonths[1]) };
  const everyYears = text.match(/(?:every|ทุก)\s*(\d+)\s*(?:years?|ปี)/i);
  if (everyYears) return { cycle: "every_n_years", cycleInterval: Number(everyYears[1]) };
  if (/\bquarterly\b|รายไตรมาส/i.test(text)) return { cycle: "every_n_months", cycleInterval: 3 };
  if (/\b(?:monthly|per month|\/\s?month|\/\s?mo)\b|รายเดือน|ประจำเดือน|\/\s*เดือน|ต่อเดือน/i.test(text)) {
    return { cycle: "monthly", cycleInterval: null };
  }
  if (/\b(?:annual|annually|yearly|per year|\/\s?year|\/\s?yr)\b|รายปี|ประจำปี|\/\s*ปี|ต่อปี/i.test(text)) {
    return { cycle: "annual", cycleInterval: null };
  }
  if (/\b(?:weekly|per week|\/\s?week)\b|รายสัปดาห์|\/\s*สัปดาห์|ต่อสัปดาห์/i.test(text)) {
    return { cycle: "weekly", cycleInterval: null };
  }
  return null;
}

function cleanLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim())
    .filter(Boolean)
    .slice(0, 400);
}

/** Markers that begin an email footer (copyright, unsubscribe, automated-sender boilerplate). */
const FOOTER_START =
  /^(?:©|copyright\b|all\s+rights\s+reserved\b|you(?:'re| are)?\s+receiv(?:ing|ed)\s+this\s+e?-?mail\b|this\s+(?:e?-?mail|message)\s+was\s+sent\s+to\b|to\s+unsubscribe\b|unsubscribe\b|manage\s+(?:your\s+)?(?:e?-?mail|notification|communication|marketing|subscription|billing)\s+preferences\b|update\s+(?:your\s+)?(?:e?-?mail|communication|subscription)\s+preferences\b|หากไม่ต้องการรับอีเมล|ยกเลิกการรับข่าวสาร|จัดการการตั้งค่าอีเมล|ตั้งค่าการรับอีเมล|อีเมลนี้ส่งโดยระบบอัตโนมัติ\s*กรุณาอย่าตอบกลับ)/i;

/** Boilerplate, account-management links, instructions and newsletter preferences that never prove a recurring bill. */
const BOILERPLATE_LINE =
  /\b(?:unsubscribe|opt[\s-]?out|mailing\s+list|email\s+preferences|notification\s+preferences|communication\s+preferences|subscription\s+preferences|billing\s+preferences|email\s+subscriptions?|newsletter\s+subscriptions?)\b|subscribe\s+to\s+(?:our\s+)?(?:newsletter|updates|blog|deals|offers|mailing\s+list)|\b(?:manage|managing|view|update|change|edit|check)\s+(?:your\s+)?(?:subscriptions?|memberships?|plans?|billing)\b|\blearn\s+more\s+about\b|ยกเลิกการรับข่าวสาร|สมัคร(?:สมาชิก)?รับข่าวสาร|ตั้งค่าการรับอีเมล|จัดการ(?:การรับข่าวสาร|การสมัคร(?:รับข้อมูล|สมาชิก)?|สมาชิก|แพ็กเกจ)/i;

/** Navigation bars like `Home | Orders | Subscriptions | Help`. */
const NAV_MENU_WORD = /\b(?:home|orders?|rides?|food|subscriptions?|account|help|support|privacy|terms|contact|settings|shop|deals|unsubscribe|preferences|lazmall)\b|หน้าหลัก|ช่วยเหลือ|ตั้งค่า|ความเป็นส่วนตัว|เงื่อนไข/i;

function isNavMenuLine(line: string): boolean {
  const parts = line.split(/\s*[|•·]\s*/).filter(Boolean);
  if (parts.length < 3) return false;
  const shortNavCount = parts.filter((part) => part.length <= 28 && NAV_MENU_WORD.test(part)).length;
  return shortNavCount >= 2;
}

/** Promotional banners, offers, calls-to-action and upsell ads in English or Thai (never evidence of this charge). */
const PROMO_AD_LINE =
  /%\s*off\b|\b(?:special\s+offer|limited[\s-]time|promo(?:tion|tional)?|coupon|voucher|cashback)\b|\b(?:subscribe\s+(?:now|today|to\b)|upgrade\s+(?:now|today|to\b)|switch\s+to\s+(?:annual|yearly|monthly)\b|renew\s+(?:your\s+)?(?:subscription|membership|plan)(?:\s+(?:today|now))?\b|start\s+(?:your\s+)?(?:subscription|membership|free\s+trial)\b|or\s+(?:get|try|join|switch|upgrade|subscribe|start)\b|try\s+.{0,40}\s+free\b|(?:get|try)\s+(?:a|an|the|your|unlimited|[\p{L}\p{N}+' .\-]{1,30}\s+(?:pass|plan|plus|pro|premium|membership|subscription))\b|from\s+(?:(?:THB|฿|US\$|USD|\$)\s*[\d,]+(?:\.\d{1,2})?|[\d,]+(?:\.\d{1,2})?\s*(?:THB|บาท|USD))\s*(?:\/|\bper\b)|join\s+.{0,40}\b(?:today|now|for|membership|club|plus|rewards?)\b|sign\s+up\s+(?:for|today|now)\b|become\s+a\s+member\b|member\s+prices?\b|free\s+delivery|ride\s+discounts?|member\s+discounts?|exclusive\s+(?:perks|deals|benefits|offers)|for\s+only\b|starting\s+at\b|as\s+low\s+as\b|you\s+saved\b|save\s+(?:more|up\s+to|\d+%)\b|earn\s+.{0,30}\bpoints\b|unlock\s+.{0,40}\b(?:benefits|perks|discounts|savings|member)\b)\b|(?:ข้อเสนอพิเศษ|โปรโมชั่น|โปรโมชัน|ส่วนลดพิเศษ|^สมัคร(?!.{0,30}(?:สำเร็จ|เรียบร้อย|แล้ว))|(?<![\u0E00-\u0E7F])สมัคร(?!.{0,30}(?:สำเร็จ|เรียบร้อย|แล้ว)).{0,40}(?:วันนี้|เลย|เพื่อรับ|ฟรี|เพียง|[\d,]+\s*บาท\s*\/\s*(?:เดือน|ปี))|ต่ออายุ.{0,24}(?:วันนี้|เลย)|ส่งฟรี(?:ตลอดเดือน|ไม่จำกัด|ทุกออเดอร์)|ประหยัด(?:ไป|ค่าส่ง|เพิ่ม|สูงสุด)|คุณประหยัด|รับสิทธิ์พิเศษ|อัปเกรดเลย|ฟรีค่าส่ง|รับส่วนลด|รับคูปอง|เริ่มต้นเพียง|เพียง\s*[\d,.]+\s*(?:บาท|THB))/iu;

/** Free-tier plan descriptions on a one-off invoice (e.g. `Membership plan: Basic (free)`, `Plan: Free tier`). */
const FREE_PLAN_LINE =
  /\b(?:free\s+(?:plan|tier|account|membership|version)\b|(?:membership|plan|tier)\b[^\n]{0,36}\(\s*free\s*\)|(?:membership|plan|tier)\s*[:：]\s*(?:[a-z]+\s+)?free\b)|แพ็กเกจฟรี|สมาชิกฟรี/i;

const TRIAL_END_EXCLUSION = /\b(?:trial\s+ends?|end(?:s|ing)?\s+on)\b|วันสิ้นสุดทดลอง|สิ้นสุด(?:ช่วง)?ทดลอง/i;

function isPromoOrFreeLine(line: string): boolean {
  if (TRIAL_END_EXCLUSION.test(line)) return false;
  if (PROMO_AD_LINE.test(line) || FREE_PLAN_LINE.test(line)) return true;
  if (/ทดลองใช้ฟรี/i.test(line) && !/สิ้นสุด/.test(line)) return true;
  return false;
}

/** Strips footers, menus, unsubscribe/preference links, offers, CTAs and free-plan notes from email lines. */
function billingLines(lines: readonly string[]): string[] {
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (i >= 2 && FOOTER_START.test(line)) break;
    if (FOOTER_START.test(line) || BOILERPLATE_LINE.test(line) || isNavMenuLine(line) || isPromoOrFreeLine(line)) {
      continue;
    }
    kept.push(line);
  }
  return kept;
}

function senderDisplayName(from: string): string | null {
  const named = from.match(/^\s*"?([^"<]+?)"?\s*</);
  if (named && named[1].trim()) return named[1].trim().replace(/\s+(?:via|from)\s+.*$/i, "");
  const address = from.match(/@([a-z0-9.-]+)/i);
  if (!address) return null;
  const parts = address[1].toLowerCase().split(".").filter((p) => !["mail", "email", "account", "billing", "no-reply", "noreply", "info", "com", "co", "th", "net", "io"].includes(p));
  return parts.length ? parts[parts.length - 1] : null;
}

const PAYMENT_WORDS =
  /\be?-?receipt\b|payment\s+(?:received|successful|confirmation|confirmed|processed|complete(?:d)?)|received\s+payment|thank\s+you\s+for\s+your\s+(?:payment|purchase|order|subscription|renewal)|thanks\s+for\s+your\s+(?:payment|purchase|order)|(?:invoice\s+(?:has\s+been\s+|is\s+)?paid|paid\s+invoice)|(?:you(?:'ve| have)|has\s+been|was)\s+(?:been\s+)?charged|charged\s+to\s+your|amount\s+paid|has\s+been\s+renewed|(?:subscription|membership)\s+renewed|auto-?renewed|renewal\s+confirmation|ใบเสร็จ|ชำระ(?:เงิน|ค่าบริการ|ยอด)?(?:สำเร็จ|เรียบร้อย|แล้ว)|ได้รับ(?:การ)?ชำระ(?:เงิน|ค่าบริการ)|ขอบคุณที่ชำระเงิน|หัก(?:บัญชี|เงิน|บัตร)(?:อัตโนมัติ)?(?:สำเร็จ|เรียบร้อย)|ตัด(?:เงิน|บัตร|ยอด)(?:อัตโนมัติ)?(?:สำเร็จ|เรียบร้อย)|ต่ออายุ(?:สมาชิก|แพ็กเกจ|บริการ)(?:สำเร็จ|เรียบร้อย|แล้ว)/i;

const PROMO_WORDS =
  /%\s*off|special\s+offer|limited[\s-]time|promo(?:tion)?\b|\bdeal\b|upgrade\s+now|subscribe\s+now|ข้อเสนอพิเศษ|โปรโมชั่น|โปรโมชัน|ส่วนลด/i;

/** Classifies what the message reports. Only successful payments become payment evidence. */
export function classifyEmailEvent(subject: string, text: string): EventKind {
  const rawLines = cleanLines(text);
  const kept = billingLines(rawLines);
  const billingAll = `${subject}\n${kept.join("\n")}`;
  const rawAll = `${subject}\n${rawLines.join("\n")}`;

  if (/\brefund(?:ed)?\b(?!\s+policy\b)|คืนเงิน/i.test(billingAll)) return "refund";
  if (/payment\s+(?:failed|declined|was\s+unsuccessful|unsuccessful)|couldn'?t\s+(?:process|charge)|card\s+was\s+declined|ชำระ(?:เงิน|ค่าบริการ)?ไม่สำเร็จ|ถูกปฏิเสธ/i.test(billingAll)) {
    return "failed_charge";
  }
  if (/subscription\s+(?:has\s+been\s+)?cancel+ed|cancellation\s+(?:confirmed|confirmation)|membership\s+(?:has\s+been\s+)?cancel+ed|ยกเลิกการ(?:สมัคร|เป็น)สมาชิก(?:แล้ว|เรียบร้อย)/i.test(billingAll)) {
    return "cancellation";
  }
  if (PAYMENT_WORDS.test(billingAll) && (extractTotalAmount(kept) || parseAmount(billingAll))) return "payment";
  if (PROMO_WORDS.test(rawAll)) return "promotion";
  return "unknown";
}

function labelled(lines: readonly string[], labels: RegExp): string | null {
  for (const line of lines) {
    const match = line.match(new RegExp(`^(?:${labels.source})\\s*[:：#]\\s*(.+)$`, "i"));
    if (match && match[1].trim()) return match[1].trim();
  }
  return null;
}

/**
 * Reads `Label: value`, `Label value` (when `parse(value)` succeeds), or neighbouring-line
 * `Label\nvalue` when `parse(next)` succeeds.
 */
function labelledOrNext<T>(
  lines: readonly string[],
  labels: RegExp,
  parse: (value: string) => T | null,
): T | null {
  const sameLine = new RegExp(`^(?:${labels.source})(?:\\s*[:：]\\s*|\\s+)(.+)$`, "i");
  for (const line of lines) {
    const match = line.match(sameLine);
    if (!match) continue;
    const parsed = parse(match[1].trim());
    if (parsed !== null) return parsed;
  }
  const bareLabel = new RegExp(`^(?:${labels.source})\\s*[:：]?\\s*$`, "i");
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (!bareLabel.test(lines[i])) continue;
    const parsed = parse(lines[i + 1]);
    if (parsed !== null) return parsed;
  }
  return null;
}

/** Declarative renewal / next-charge / service-through date markers (anywhere in a billing line). */
const RENEWAL_MARKER =
  /(?:next\s+(?:billing|payment|charge)\s+date|renews?(?:\s+on)?|renewal\s+date|will\s+(?:auto-?)?renew\s+on|will\s+be\s+(?:charged|billed)\s+(?:again\s+)?on|service\s+through|วัน(?:ที่)?ต่ออายุ|ต่ออายุ(?:อัตโนมัติ)?(?:ใน)?(?:วันที่)?|วัน(?:ที่)?เรียกเก็บ(?:เงิน)?ครั้งถัดไป|เรียกเก็บ(?:เงิน)?ครั้งถัดไป(?:ใน)?(?:วันที่)?|รอบบิลถัดไป|ตัด(?:เงิน|บัตร|ยอด)ครั้งถัดไป(?:ใน)?(?:วันที่)?)/i;

function extractRenewalDate(
  lines: readonly string[],
  allowExpires = false,
  dateOptions?: ParseEmailDateOptions,
): string | null {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = line.match(RENEWAL_MARKER);
    if (!match || match.index === undefined) continue;
    const after = line.slice(match.index + match[0].length);
    const sameLineDate = parseEmailDate(after, dateOptions);
    if (sameLineDate) return sameLineDate;
    if (/^\s*[:：]?\s*$/.test(after) && i + 1 < lines.length) {
      const nextLineDate = parseEmailDate(lines[i + 1], dateOptions);
      if (nextLineDate) return nextLineDate;
    }
  }
  if (allowExpires) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/\b(?:warranty|voucher|coupon|gift\s+card)\b|รับประกัน|คูปอง/i.test(line)) continue;
      const match = line.match(/^expires?(?:\s+on)?(?:\s*[:：]\s*|\s+)(.+)$/i);
      if (match) {
        const parsed = parseEmailDate(match[1], dateOptions);
        if (parsed) return parsed;
      } else if (/^expires?(?:\s+on)?\s*[:：]?\s*$/i.test(line) && i + 1 < lines.length) {
        const parsed = parseEmailDate(lines[i + 1], dateOptions);
        if (parsed) return parsed;
      }
    }
  }
  return null;
}

const PRIMARY_TOTAL_SOURCE =
  "(?:grand\\s+|net\\s+|order\\s+)?total(?:\\s+(?:paid|charged|amount|due|billed))?|(?:your\\s+)?total\\s+for\\s+this\\s+(?:transaction|order|purchase)|amount\\s+(?:paid|charged|billed|due)|payment\\s+amount|charge\\s+amount|ยอดชำระ(?:ทั้งสิ้น|ทั้งหมด|สุทธิ)?|ยอดรวม(?:ทั้งสิ้น|ทั้งหมด|สุทธิ)?|ยอดสุทธิ|ยอดเงิน(?:ที่ชำระ|รวม)|จำนวนเงินที่ชำระ|รวม(?:เงิน|เป็นเงิน)?(?:ทั้งสิ้น|ทั้งหมด|สุทธิ)?|ราคารวม";

const SECONDARY_TOTAL_SOURCE = "total\\s+price|amount|price|จำนวนเงิน(?:ทั้งสิ้น|ทั้งหมด|สุทธิ)?";

function buildTotalMatchers(labelSource: string) {
  return {
    sameLine: new RegExp(
      `^(?:${labelSource})(?:\\s*\\((THB|USD|บาท)\\))?(?:\\s*[:：]\\s*|\\s+)(.+)$`,
      "i",
    ),
    bareLabel: new RegExp(
      `^(?:${labelSource})(?:\\s*\\((THB|USD|บาท)\\))?\\s*[:：]?\\s*$`,
      "i",
    ),
  };
}

const PRIMARY_TOTAL = buildTotalMatchers(PRIMARY_TOTAL_SOURCE);
const SECONDARY_TOTAL = buildTotalMatchers(SECONDARY_TOTAL_SOURCE);

const CLEAN_NEXT_LINE_AMOUNT =
  /^(?:(?:THB|฿|US\$|USD|\$)\s*[\d,]+(?:\.\d{1,2})?(?:\s*(?:USD|THB))?|[\d,]+(?:\.\d{1,2})?\s*(?:THB|บาท|USD))(?:\s*(?:\/|\bper\b|\(|รวม|ราย|ต่อ).*)?$/i;

const BARE_NUMBER_LINE = /^([\d,]+(?:\.\d{1,2})?)$/;

function labelCurrency(raw: string | undefined): Currency | null {
  if (!raw) return null;
  return raw.toUpperCase() === "USD" ? "USD" : "THB";
}

function uniqueAmounts(list: readonly { amount: number; currency: Currency }[]): { amount: number; currency: Currency }[] {
  const seen = new Map<string, { amount: number; currency: Currency }>();
  for (const item of list) {
    seen.set(`${item.currency}:${item.amount}`, item);
  }
  return [...seen.values()];
}

function collectTotals(
  lines: readonly string[],
  matchers: { sameLine: RegExp; bareLabel: RegExp },
): {
  ambiguous: boolean;
  found: { amount: number; currency: Currency; cycleHint: { cycle: DiscoveryCycle; cycleInterval: number | null } | null }[];
} {
  const found: { amount: number; currency: Currency; cycleHint: { cycle: DiscoveryCycle; cycleInterval: number | null } | null }[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const bare = line.match(matchers.bareLabel);
    if (bare) {
      const next = lines[i + 1];
      if (!next) continue;
      const hintCurrency = labelCurrency(bare[1]);
      const nextAmounts = uniqueAmounts(parseAllAmounts(next));
      if (nextAmounts.length > 1) return { ambiguous: true, found };
      if (nextAmounts.length === 1 && CLEAN_NEXT_LINE_AMOUNT.test(next)) {
        found.push({ ...nextAmounts[0], cycleHint: parseCycle(next) });
        continue;
      }
      if (nextAmounts.length === 0 && hintCurrency) {
        const bareNum = next.match(BARE_NUMBER_LINE);
        const amount = bareNum ? parseMinor(bareNum[1]) : null;
        if (amount !== null) {
          found.push({ amount, currency: hintCurrency, cycleHint: null });
        }
      }
      continue;
    }

    const same = line.match(matchers.sameLine);
    if (!same) continue;
    const hintCurrency = labelCurrency(same[1]);
    const rest = same[2];
    const amounts = uniqueAmounts(parseAllAmounts(rest));
    if (amounts.length > 1) return { ambiguous: true, found };
    if (amounts.length === 1) {
      found.push({ ...amounts[0], cycleHint: parseCycle(rest) });
    } else if (hintCurrency) {
      const bareNum = rest.match(BARE_NUMBER_LINE);
      const amount = bareNum ? parseMinor(bareNum[1]) : null;
      if (amount !== null) {
        found.push({ amount, currency: hintCurrency, cycleHint: parseCycle(rest) });
      }
    }
  }

  return { ambiguous: false, found };
}

/**
 * Extracts an unambiguous total amount from labelled total lines, including HTML layouts
 * where the label and the number appear on neighbouring lines. When no total label exists
 * and the email contains only one unique amount, returns that amount (never guesses between
 * competing amounts).
 */
function extractTotalAmount(lines: readonly string[]): {
  amount: number;
  currency: Currency;
  cycleHint: { cycle: DiscoveryCycle; cycleInterval: number | null } | null;
} | null {
  for (const matchers of [PRIMARY_TOTAL, SECONDARY_TOTAL]) {
    const { ambiguous, found } = collectTotals(lines, matchers);
    if (ambiguous) return null;
    if (!found.length) continue;
    const distinct = uniqueAmounts(found);
    if (distinct.length !== 1) return null;
    const cycleHint = found.find((f) => f.cycleHint)?.cycleHint ?? null;
    return { amount: distinct[0].amount, currency: distinct[0].currency, cycleHint };
  }
  const allDistinct = uniqueAmounts(lines.flatMap((line) => parseAllAmounts(line)));
  if (allDistinct.length === 1) {
    return { amount: allDistinct[0].amount, currency: allDistinct[0].currency, cycleHint: null };
  }
  return null;
}

/** Parenthesized billing cycle on an item/plan line, e.g. `iCloud+ with 200 GB (Monthly)` or `YouTube Premium (รายเดือน)`. */
const BRACKETED_CYCLE =
  /\((?:monthly|annual|annually|yearly|weekly|quarterly|รายเดือน|รายปี|รายสัปดาห์|รายไตรมาส)\)/i;

/** Per-period charge rate on a billing line (promo ads are already stripped). */
const PERIOD_RATE =
  /(?:(?:THB|฿|US\$|USD|\$)\s*[\d,]+(?:\.\d{1,2})?|[\d,]+(?:\.\d{1,2})?\s*(?:THB|บาท|USD))\s*(?:\/\s*(?:month|mo|year|yr|week|เดือน|ปี|สัปดาห์)|\bper\s+(?:month|year|week)\b|ต่อ(?:เดือน|ปี|สัปดาห์))/i;

/**
 * Explicit declarative recurring, paid membership, domain/service renewal, or recurring utility-bill
 * wording tied to THIS charge (never offers, calls to action, account-management links or free plans).
 */
const RECURRING_WORDING =
  /\b(?:subscription|membership)\s+(?:receipt|invoice|payment|charge|fee|renewal|billing|plan|order|confirmed|renewed)\b|\b(?:your\s+)?(?:[\p{L}\p{N}+' .\-]{1,36}\s+)?(?:subscription|membership)\s+(?:has\s+been\s+|was\s+|is\s+)?(?:renewed|charged|billed|paid|activated|confirmed)\b|\b(?:paid|billed|charged|payment(?:\s+(?:received|for))?|receipt\s+for|thank\s+you\s+for|you(?:'ve| have)\s+subscribed\s+to)\b.{0,45}\b(?:subscription|membership|on\s+google\s+play|to\s+\p{L})\b|\b(?:monthly|annual|yearly|weekly|quarterly|paid|plus|pro|premium|family|individual|auto-?renewing)\s+(?:subscription|membership)\b|\b(?:subscription|membership)\s*(?:\(|[:：—–-])\s*(?:monthly|annual|yearly|weekly|auto-?renew)|^(?:subscription|membership)\s*[:：]|\b(?:domain|hosting|ssl|certificate|licen[cs]e|service)\s+renewal\b|\brenewal\s+(?:of|for)\s+(?:your\s+)?(?:domain|hosting|ssl|certificate|licen[cs]e)\b|\b(?:auto-?renew(?:al|s|ed|ing)?|renews?\s+(?:automatically|every|on\b|[A-Z][a-z]{2,8}\.?\s+\d{1,2}|\d{1,2}\s+[A-Za-zก-๙]|\d{4}-\d{2}-\d{2})|automatic(?:ally)?\s+(?:renew(?:al|s|ed)?|billing|payment)|auto-?pay|recurring\s+(?:payment|charge|bill|billing|plan|invoice))\b|\b(?:billing\s+cycle|billing\s+period|service\s+period|service\s+through|next\s+(?:billing|payment|charge)\s+date|renewal\s+date|trial\s+ends?)\b|\b(?:monthly|annual|yearly|weekly)\s+(?:plan|bill|statement|charge|fee|service)\b|\bbilled\s+(?:monthly|annually|yearly|weekly)\b|\b(?:utility|electric(?:ity)?|water|phone|mobile|internet|broadband|fiber|fibre|postpaid)\s+(?:bill|statement|service\s+charge|invoice)\b|\b(?:insurance\s+(?:premium|renewal|policy\s+renewal)|policy\s+renewal|monthly\s+rent|rent\s+(?:bill|invoice|receipt|payment))\b|ค่าสมาชิก|ต่ออายุ(?:สมาชิก|แพ็กเกจ|บริการ|อัตโนมัติ|โดเมน|โฮสติ้ง|ใบรับรอง|ไลเซนส์)|การสมัครสมาชิก|บิลสมาชิก|รอบบิล|รอบการเรียกเก็บ|วันต่ออายุ|เรียกเก็บ(?:เงิน)?ครั้งถัดไป|ตัด(?:เงิน|บัตร|ยอด)(?:อัตโนมัติ|ครั้งถัดไป)|หักบัญชีอัตโนมัติ|เรียกเก็บ(?:เงิน)?อัตโนมัติ|ชำระอัตโนมัติ|วันสิ้นสุดทดลอง|ทดลองใช้.*สิ้นสุด|(?:แพ็กเกจ|ค่าบริการ|บิล|แผน|สมาชิก)(?:แบบ)?(?:รายเดือน|รายปี|รายสัปดาห์|รายไตรมาส|ประจำเดือน|ประจำปี)|ใบแจ้ง(?:ค่าบริการ|ยอดค่าบริการ|หนี้ค่าบริการ)|หมายเลขบริการ|ค่าบริการโทรศัพท์|ค่าโทรศัพท์(?:รายเดือน)?|ค่ามือถือ|ค่าอินเทอร์เน็ต|ค่าเน็ตบ้าน|ค่าไฟฟ้า|ค่าไฟประจำเดือน|ค่าน้ำประปา|ค่าส่วนกลาง|ค่าเช่า(?:ห้อง|บ้าน|คอนโด|รายเดือน)?|เบี้ยประกัน|ต่ออายุกรมธรรม์/iu;

const EXPLICIT_RENEWAL_WORDING =
  /\b(?:domain|hosting|ssl|certificate|licen[cs]e|service|subscription|membership|policy)\s+renewal\b|\brenewal\s+(?:of|for)\b|ต่ออายุ(?:โดเมน|โฮสติ้ง|ใบรับรอง|ไลเซนส์|สมาชิก|กรมธรรม์)/i;

const TERM_DURATION_LINE =
  /^(?:(?:term|duration|period|length|billing\s+term)\s*[:：]\s*)?(\d+)\s*(year|yr|years|yrs|month|mo|months|mos|ปี|เดือน)\s*$/i;

function inferTermDurationCycle(lines: readonly string[]): { cycle: DiscoveryCycle; cycleInterval: number | null } | null {
  const candidates = new Map<string, { cycle: DiscoveryCycle; cycleInterval: number | null }>();
  for (const line of lines) {
    if (NON_BILLING_RANGE_LINE.test(line)) continue;
    const match = line.match(TERM_DURATION_LINE);
    if (!match) continue;
    const count = Number(match[1]);
    const unit = match[2].toLowerCase();
    let found: { cycle: DiscoveryCycle; cycleInterval: number | null } | null = null;
    if (unit === "year" || unit === "yr" || unit === "years" || unit === "yrs" || unit === "ปี") {
      if (count === 1) found = { cycle: "annual", cycleInterval: null };
      else if (count >= 2 && count <= 5) found = { cycle: "every_n_years", cycleInterval: count };
    } else if (count === 1) {
      found = { cycle: "monthly", cycleInterval: null };
    } else if (count === 12) {
      found = { cycle: "annual", cycleInterval: null };
    } else if (count >= 2 && count <= 11) {
      found = { cycle: "every_n_months", cycleInterval: count };
    }
    if (found) candidates.set(`${found.cycle}:${found.cycleInterval ?? ""}`, found);
  }
  if (candidates.size !== 1) return null;
  return [...candidates.values()][0];
}

function extractPeriodRateAmounts(line: string): { amount: number; currency: Currency }[] {
  const results: { amount: number; currency: Currency }[] = [];
  const rateRegex = new RegExp(PERIOD_RATE.source, "gi");
  for (const match of line.matchAll(rateRegex)) {
    const parsed = parseAmount(match[0]);
    if (parsed) results.push(parsed);
  }
  return results;
}

/**
 * A per-period recurring price on a line that differs from what was actually paid
 * (allowing tax up to 25%, or an explicit seat count / annualised breakdown) describes
 * another product rather than this purchase, so it must not count as recurring evidence.
 */
function isMismatchedRecurringRateLine(
  line: string,
  paidAmounts: readonly { amount: number; currency: Currency }[],
  allLines: readonly string[],
): boolean {
  if (!paidAmounts.length) return false;
  const rates = extractPeriodRateAmounts(line);
  if (!rates.length) return false;

  const qtyMatches = allLines
    .map((l) => l.match(/\b(?:qty|quantity)\s*[:：]?\s*(\d+)\b|\b(\d+)\s+seats?\b/i))
    .map((m) => Number(m?.[1] ?? m?.[2] ?? 0))
    .filter((n) => n >= 2 && n <= 100);
  const mentionsAnnual = allLines.some((l) => /\b(?:annual|annually|yearly|12\s*months?)\b|รายปี/i.test(l));

  const matchesPaid = (rate: { amount: number; currency: Currency }): boolean =>
    paidAmounts.some((paid) => {
      if (paid.currency !== rate.currency) return false;
      const fits = (expected: number) =>
        paid.amount >= Math.round(expected * 0.98) && paid.amount <= Math.round(expected * 1.25);
      if (fits(rate.amount)) return true;
      if (qtyMatches.some((qty) => fits(rate.amount * qty))) return true;
      if (mentionsAnnual && fits(rate.amount * 12)) return true;
      return false;
    });

  return !rates.some(matchesPaid);
}

function isRecurringLine(line: string): boolean {
  return RECURRING_WORDING.test(line) || BRACKETED_CYCLE.test(line) || PERIOD_RATE.test(line);
}

function hasRecurringWording(subject: string, lines: readonly string[]): boolean {
  if (!isPromoOrFreeLine(subject) && !BOILERPLATE_LINE.test(subject) && isRecurringLine(subject)) {
    return true;
  }
  return lines.some((line) => isRecurringLine(line));
}

function inferUnambiguousBodyCycle(subject: string, lines: readonly string[]): { cycle: DiscoveryCycle; cycleInterval: number | null } | null {
  const candidates = new Map<string, { cycle: DiscoveryCycle; cycleInterval: number | null }>();
  const sources = [
    ...(!isPromoOrFreeLine(subject) && !BOILERPLATE_LINE.test(subject) ? [subject] : []),
    ...lines.filter((line) => isRecurringLine(line)),
  ];
  for (const text of sources) {
    const found = parseCycle(text);
    if (found) {
      candidates.set(`${found.cycle}:${found.cycleInterval ?? ""}`, found);
    }
  }
  if (candidates.size !== 1) return null;
  return [...candidates.values()][0];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripCycleWords(value: string): string {
  return value
    .replace(/\s*\((?:monthly|annual|annually|yearly|weekly|quarterly|รายเดือน|รายปี|รายสัปดาห์|รายไตรมาส)\)\s*/gi, " ")
    .replace(/\s*[,:\-–—]\s*(?:monthly|annual|annually|yearly|weekly)\s*(?:plan|subscription)?\s*$/i, "")
    .replace(/\s+\b(?:monthly|annual|annually|yearly|weekly)\b\s*$/i, "")
    .replace(/\s*(?:รายเดือน|รายปี|รายสัปดาห์)\s*$/i, "")
    .replace(/[,:;–—-]+\s*$/, "")
    .trim();
}

const GENERIC_PLAN_NAME =
  /^(?:(?:basic|starter|standard|plus|pro|professional|premium|business|team|teams|enterprise|personal|individual|family|student|creator|growth|scale|hobby|core|essential|essentials|advanced|ultimate|ultra|max|lite|gold|silver|platinum)\s+)*(?:plan|tier|edition|subscription|membership|package|seat|seats|licen[cs]e)$|^(?:basic|starter|standard|plus|pro|professional|premium|business|team|teams|enterprise|personal|individual|family|student|creator|growth|scale|hobby|core|essential|essentials|advanced|ultimate|ultra|max|lite)$/i;

/** Billing-unit, seat, user-role, capacity, or fee descriptions that are not product names on their own. */
const NON_PRODUCT_ITEM_LINE =
  /\b(?:seats?|users?|members?|licen[cs]es?|add-?ons?|overages?|quotas?|allowances?|fees?|charges?)\b|^\d+\s*(?:gb|tb|mb|seats?|users?|members?|licen[cs]es?|credits?|hours?|requests?|tokens?)\b/i;

function cleanMerchantBrand(sender: string): string {
  const cleaned = sender
    .replace(/(?:\s*,?\s*\b(?:inc|llc|ltd|limited|corp|corporation|co|pbc|pte|gmbh|labs?|technologies|software|orbit)\b\.?)+$/i, "")
    .replace(/[,\s]+$/, "")
    .trim();
  return cleaned || sender;
}

function qualifyGenericPlanName(sender: string | null, itemTitle: string): { merchantName: string; plan: string | null } {
  if (!sender) return { merchantName: itemTitle, plan: null };
  const brand = cleanMerchantBrand(sender);
  if (GENERIC_PLAN_NAME.test(itemTitle)) {
    const tier = itemTitle.replace(/\s+(?:plan|tier|edition|subscription|membership|package)$/i, "").trim();
    if (!tier || /^(?:plan|tier|edition|subscription|membership|package|seat|seats|licen[cs]e)$/i.test(tier)) {
      return { merchantName: brand, plan: itemTitle };
    }
    return { merchantName: `${brand} ${tier}`, plan: itemTitle };
  }
  // Seat/user/capacity/fee line items (e.g. `Full seat (Professional)`) do not name a standalone product: use the merchant.
  if (NON_PRODUCT_ITEM_LINE.test(itemTitle) && !itemTitle.toLowerCase().includes(brand.toLowerCase())) {
    return { merchantName: brand, plan: itemTitle };
  }
  return { merchantName: itemTitle, plan: null };
}

const STOREFRONT_SENDER = /^(?:apple|google\s+play|app\s+store)$/i;
const METADATA_OR_GREETING_LINE =
  /^(?:receipt|e-?receipt|invoice|order\b|date\b|paid\b|total\b|subtotal|tax\b|vat\b|qty\b|quantity|amount\b|payment\b|billing\b|renews?\b|item\s+price\b|thank\s+you|thanks\b|hello|hi\b|dear\b|ใบเสร็จ|ขอบคุณ|วันที่|ยอด|รวม|ชำระ|ต่ออายุ)/i;

function isCleanItemTitle(line: string | undefined): line is string {
  if (!line) return false;
  const trimmed = line.trim();
  if (trimmed.length < 2 || trimmed.length > 80) return false;
  if (METADATA_OR_GREETING_LINE.test(trimmed)) return false;
  if (parseAllAmounts(trimmed).length > 0) return false;
  if (/^[\d\s.,:/-]+$/.test(trimmed)) return false;
  return true;
}

/**
 * Extracts the actual subscribed item name from storefront receipts (Apple, Google Play),
 * Stripe-style receipts with a service period above the item line, or multi-product
 * platform receipts (such as Microsoft 365 Personal).
 */
function extractItemServiceName(input: {
  sender: string | null;
  lines: readonly string[];
  servicePeriod: ServicePeriodMatch | null;
}): { merchantName: string; plan: string | null } | null {
  const { sender, lines, servicePeriod } = input;

  // 1. Storefront receipts (Apple, Google Play): name the subscribed app/service, not the store.
  if (sender && STOREFRONT_SENDER.test(sender)) {
    // Declarative confirmation: `You've subscribed to YouTube Premium on Google Play`
    for (const line of lines) {
      const subTo = line.match(/\byou(?:'ve| have)\s+subscribed\s+to\s+(.+?)\s+(?:on|via|through)\b/i);
      if (subTo) {
        const cleaned = stripCycleWords(subTo[1]);
        if (isCleanItemTitle(cleaned)) return { merchantName: cleaned, plan: null };
      }
    }
    // Item with bracketed cycle: `iCloud+ with 200 GB (Monthly)` / `YouTube Premium (รายเดือน)`
    const bracketIndex = lines.findIndex((line) => BRACKETED_CYCLE.test(line));
    if (bracketIndex >= 0) {
      const cleaned = stripCycleWords(lines[bracketIndex]);
      if (isCleanItemTitle(cleaned)) {
        const prev = lines[bracketIndex - 1];
        if (
          isCleanItemTitle(prev) &&
          prev.length < cleaned.length &&
          cleaned.toLowerCase().startsWith(prev.toLowerCase())
        ) {
          return { merchantName: prev, plan: cleaned };
        }
        return { merchantName: cleaned, plan: null };
      }
    }
    // Storefront item-price line: `YouTube Premium (YouTube) ฿179.00/month`
    for (const line of lines) {
      if (!PERIOD_RATE.test(line)) continue;
      const beforeAmt = line.split(AMOUNT_TOKEN)[0]?.trim() ?? "";
      const cleaned = stripCycleWords(beforeAmt.replace(/\s*\([^)]+\)\s*$/, "").trim());
      if (isCleanItemTitle(cleaned)) return { merchantName: cleaned, plan: null };
    }
    const renewsIndex = lines.findIndex((line) => /^(?:renews?\b|ต่ออายุ)/i.test(line));
    if (renewsIndex > 0) {
      const above = stripCycleWords(lines[renewsIndex - 1]);
      if (isCleanItemTitle(above)) return { merchantName: above, plan: null };
    }
  }

  // 2. Stripe-style receipts: service period line (`Dec 5, 2026 – Jan 5, 2027` or `Nov 30 – Dec 30, 2026`)
  // immediately above the item (`Claude Pro` / `Cursor Pro` / `Plus Plan, Monthly` / `Qty 1`).
  if (servicePeriod && servicePeriod.lineIndex + 1 < lines.length) {
    const nextLine = stripCycleWords(lines[servicePeriod.lineIndex + 1]);
    if (isCleanItemTitle(nextLine)) {
      const afterItem = lines[servicePeriod.lineIndex + 2] ?? "";
      if (/^qty\b/i.test(afterItem) || parseAllAmounts(afterItem).length > 0) {
        return qualifyGenericPlanName(sender, nextLine);
      }
    }
  }

  // 3. Multi-product platform receipts (e.g. Microsoft 365 Personal): a clean product line starting
  // with the sender's name right before a duration, renewal, or rate line.
  if (sender && !isKnownRecurringOnlySender("", sender)) {
    const senderPrefix = new RegExp(`^${escapeRegExp(sender)}[\\p{L}\\p{N}+' -]{1,50}$`, "iu");
    for (let i = 0; i < lines.length - 1; i += 1) {
      const cleaned = stripCycleWords(lines[i]);
      if (!isCleanItemTitle(cleaned) || cleaned.length <= sender.length) continue;
      if (!senderPrefix.test(cleaned)) continue;
      const lookahead = lines.slice(i + 1, i + 3).join("\n");
      if (RENEWAL_MARKER.test(lookahead) || PERIOD_RATE.test(lookahead) || /^\d+\s*(?:month|year|week)s?\b/i.test(lines[i + 1])) {
        return { merchantName: cleaned, plan: null };
      }
    }
  }

  return null;
}

/**
 * Resolves a more specific product name for platform memberships (for example,
 * "GrabUnlimited", "Upwork Freelancer Plus", "iCloud+", "YouTube Premium", "Claude Pro",
 * "Cursor Pro", "Microsoft 365 Personal") so a subscription does not share a merchant key
 * with unrelated one-off orders from the same sender.
 */
function resolveMerchantName(input: {
  merchantLine: string | null;
  from: string;
  subject: string;
  plan: string | null;
  lines: readonly string[];
  servicePeriod: ServicePeriodMatch | null;
  recurringSignal: boolean;
}): { merchantName: string | null; plan: string | null } {
  if (input.merchantLine) return { merchantName: input.merchantLine.slice(0, 120), plan: input.plan };
  const sender = senderDisplayName(input.from);
  if (!sender) return { merchantName: null, plan: input.plan };

  if (input.recurringSignal) {
    const itemName = extractItemServiceName({
      sender,
      lines: input.lines,
      servicePeriod: input.servicePeriod,
    });
    if (itemName) {
      return {
        merchantName: itemName.merchantName.slice(0, 120),
        plan: input.plan ?? itemName.plan?.slice(0, 120) ?? null,
      };
    }

    const senderPattern = new RegExp(`^(${escapeRegExp(sender)}[\\p{L}\\p{N}+' -]{1,50})`, "iu");
    if (input.plan) {
      const cleanedPlan = stripCycleWords(input.plan);
      if (senderPattern.test(cleanedPlan) && cleanedPlan.length > sender.length) {
        return { merchantName: cleanedPlan.slice(0, 120), plan: input.plan };
      }
    }
    const subjectMatch = input.subject.match(
      new RegExp(`\\b(${escapeRegExp(sender)}[\\p{L}\\p{N}+'-]*(?:\\s+[\\p{L}\\p{N}+'-]+){0,3})\\s+(?:subscription|membership|plan)\\b`, "iu"),
    );
    if (subjectMatch) {
      const candidate = stripCycleWords(subjectMatch[1]);
      if (candidate.length > sender.length) {
        return { merchantName: candidate.slice(0, 120), plan: input.plan };
      }
    }
  }
  return { merchantName: sender.slice(0, 120), plan: input.plan };
}

const ITEM_LINE = /^(?:[-*•]\s*|item\s*[:：]\s*)(.+?)\s*(?:[:：—–-]\s*|\s{2,})((?:THB|฿|USD|US\$|\$)\s*[\d,]+(?:\.\d{1,2})?|[\d,]+(?:\.\d{1,2})?\s*(?:THB|บาท|USD))\s*(.*)$/i;

/**
 * Extracts the payment line items from one email. A message that bills several services
 * (an app store receipt, for example) returns one line item per service.
 */
export function parseEmailEvidence(message: EmailMessageInput): EmailLineItem[] {
  const rawLines = cleanLines(message.text);
  const lines = billingLines(rawLines);
  const eventKind = classifyEmailEvent(message.subject, message.text);
  const merchantLine = labelled(lines, /merchant|service|provider|seller|ผู้ให้บริการ|บริการ/);
  const billingAccount = labelled(lines, /account|billing\s+account|billed\s+to|บัญชี/)?.slice(0, 120) ?? null;
  const plan = labelled(lines, /plan|แพ็กเกจ|แผน/)?.slice(0, 120) ?? null;
  const invoiceRef = (
    labelled(lines, /(?:invoice|order|transaction|receipt)\s*(?:id|no\.?|number)?|เลขที่ใบเสร็จ|เลขที่รายการ/) ??
    labelledOrNext(
      lines,
      /(?:invoice|order|transaction|receipt)\s+(?:id|no\.?|number)|เลขที่ใบเสร็จ|เลขที่รายการ/,
      (value) => (/^[A-Za-z0-9][A-Za-z0-9._-]{2,}$/.test(value.trim()) ? value.trim() : null),
    )
  )
    ?.split(/\s+/)[0]
    ?.slice(0, 120) ?? null;
  const items: { name: string; amount: number; currency: Currency; rest: string }[] = [];
  for (const line of lines) {
    const match = line.match(ITEM_LINE);
    if (!match) continue;
    const parsed = parseAmount(match[2]);
    if (!parsed) continue;
    items.push({ name: match[1].trim().slice(0, 120), amount: parsed.amount, currency: parsed.currency, rest: match[3] ?? "" });
  }

  const totalExtracted = items.length >= 2 ? null : extractTotalAmount(lines);
  const paidAmounts: { amount: number; currency: Currency }[] = [
    ...(totalExtracted ? [{ amount: totalExtracted.amount, currency: totalExtracted.currency }] : []),
    ...items.map((item) => ({ amount: item.amount, currency: item.currency })),
  ];
  const primaryCurrency = paidAmounts[0]?.currency ?? parseAmount(lines.join("\n"))?.currency ?? null;
  const mailSlashOrder = inferMailSlashDateOrder(message.subject, lines);
  const thaiOrThb = isThaiOrThbMail(message.from, message.subject, lines, primaryCurrency);
  const defaultSlashOrder: NumericDateOrder | null = mailSlashOrder ?? (thaiOrThb ? "dmy" : null);
  const receivedDate = parseEmailDate(message.receivedAt);

  const paymentDateLabels = /(?:payment|paid|charge|transaction|order)\s*(?:date|on)?|date\s+paid|paid|date|วันที่ชำระ|วันที่/;
  let inferredPaymentSlashOrder: NumericDateOrder | null = null;
  const paymentDateOptions: ParseEmailDateOptions = {
    slashOrder: defaultSlashOrder,
    disambiguate: (dmy, mdy) => {
      if (mailSlashOrder) return mailSlashOrder;
      if (receivedDate) {
        const dmyFits = fitsPaymentReceivedDate(dmy, receivedDate);
        const mdyFits = fitsPaymentReceivedDate(mdy, receivedDate);
        if (dmyFits && !mdyFits) {
          inferredPaymentSlashOrder = "dmy";
          return "dmy";
        }
        if (mdyFits && !dmyFits) {
          inferredPaymentSlashOrder = "mdy";
          return "mdy";
        }
      }
      return thaiOrThb ? "dmy" : null;
    },
  };
  const dateLike = new RegExp(SINGLE_DATE_PATTERN.source);
  const hasExplicitPaymentDate = labelledOrNext(lines, paymentDateLabels, (value) =>
    dateLike.test(value) ? value : null,
  );
  const parsedPaymentDate = labelledOrNext(lines, paymentDateLabels, (value) =>
    parseEmailDate(value, paymentDateOptions),
  );
  const paidOn = parsedPaymentDate ?? (hasExplicitPaymentDate ? null : receivedDate);

  const headerCycle =
    labelledOrNext(lines, /billing\s+cycle|billing\s+period|cycle|รอบบิล/, parseCycle) ??
    parseCycle(plan ?? "");
  const effectiveDefaultSlashOrder: NumericDateOrder | null =
    mailSlashOrder ?? inferredPaymentSlashOrder ?? (thaiOrThb ? "dmy" : null);
  const servicePeriod = extractServicePeriod(message.subject, lines, { slashOrder: effectiveDefaultSlashOrder });
  const senderName = senderDisplayName(message.from);
  const knownRecurringSender = isKnownRecurringOnlySender(message.from, merchantLine ?? senderName);

  const evidenceLines = lines.filter((line) => !isMismatchedRecurringRateLine(line, paidAmounts, lines));
  const hasExplicitRenewalWording =
    EXPLICIT_RENEWAL_WORDING.test(message.subject) || evidenceLines.some((line) => EXPLICIT_RENEWAL_WORDING.test(line));
  const recurringWording = hasRecurringWording(message.subject, evidenceLines);
  const resolvedCycle =
    headerCycle ??
    totalExtracted?.cycleHint ??
    (servicePeriod ? { cycle: servicePeriod.cycle, cycleInterval: servicePeriod.cycleInterval } : null) ??
    inferUnambiguousBodyCycle(message.subject, evidenceLines) ??
    (recurringWording ? inferTermDurationCycle(evidenceLines) : null);

  const renewalAnchor = paidOn ?? receivedDate;
  const renewalDateOptions: ParseEmailDateOptions = {
    slashOrder: effectiveDefaultSlashOrder,
    disambiguate: (dmy, mdy) => {
      if (mailSlashOrder) return mailSlashOrder;
      if (renewalAnchor && resolvedCycle) {
        const dmyFits = fitsRenewalCycle(renewalAnchor, dmy, resolvedCycle.cycle, resolvedCycle.cycleInterval);
        const mdyFits = fitsRenewalCycle(renewalAnchor, mdy, resolvedCycle.cycle, resolvedCycle.cycleInterval);
        if (dmyFits && !mdyFits) return "dmy";
        if (mdyFits && !dmyFits) return "mdy";
      }
      if (inferredPaymentSlashOrder) return inferredPaymentSlashOrder;
      if (renewalAnchor) {
        const dmyFuture = dmy > renewalAnchor;
        const mdyFuture = mdy > renewalAnchor;
        if (dmyFuture && !mdyFuture) return "dmy";
        if (mdyFuture && !dmyFuture) return "mdy";
      }
      return thaiOrThb ? "dmy" : null;
    },
  };
  const renewalDate = extractRenewalDate(evidenceLines, hasExplicitRenewalWording, renewalDateOptions);
  const trialEndDate = labelledOrNext(
    evidenceLines,
    /(?:free\s+)?trial\s+ends?(?:\s+on)?|วันสิ้นสุดทดลอง(?:ใช้)?/,
    (value) => parseEmailDate(value, renewalDateOptions),
  );

  const base = {
    eventKind,
    billingAccount,
    billingAccountMasked: maskAccount(billingAccount),
    paidOn,
    invoiceRef,
    renewalDate,
    trialEndDate,
  };

  if (items.length >= 2) {
    const headerRecurring = Boolean(
      knownRecurringSender || headerCycle || servicePeriod || renewalDate || trialEndDate || hasRecurringWording(message.subject, []),
    );
    return items.slice(0, 20).map((item, index) => {
      const cycle = parseCycle(item.rest) ?? headerCycle ?? (servicePeriod ? { cycle: servicePeriod.cycle, cycleInterval: servicePeriod.cycleInterval } : null);
      const recurringSignal = Boolean(
        cycle || headerRecurring || isRecurringLine(`${item.name} ${item.rest}`),
      );
      return {
        ...base,
        lineItemKey: `item-${index + 1}`,
        merchantName: item.name,
        plan: null,
        amountInMinorUnits: item.amount,
        currency: item.currency,
        // One invoice id covers several services here, so it cannot identify one charge.
        invoiceRef: invoiceRef ? `${invoiceRef}#${index + 1}` : null,
        cycle: cycle?.cycle ?? null,
        cycleInterval: cycle?.cycleInterval ?? null,
        recurringSignal,
      };
    });
  }

  const amount = totalExtracted
    ? { amount: totalExtracted.amount, currency: totalExtracted.currency }
    : items[0]
      ? { amount: items[0].amount, currency: items[0].currency }
      : null;
  const cycle = resolvedCycle;
  const recurringSignal = Boolean(
    knownRecurringSender ||
      cycle ||
      servicePeriod ||
      renewalDate ||
      trialEndDate ||
      recurringWording,
  );
  const resolved = resolveMerchantName({
    merchantLine,
    from: message.from,
    subject: message.subject,
    plan,
    lines: evidenceLines,
    servicePeriod,
    recurringSignal,
  });

  return [
    {
      ...base,
      lineItemKey: "",
      merchantName: resolved.merchantName,
      plan: resolved.plan,
      amountInMinorUnits: amount?.amount ?? null,
      currency: amount?.currency ?? null,
      cycle: cycle?.cycle ?? null,
      cycleInterval: cycle?.cycleInterval ?? null,
      recurringSignal,
    },
  ];
}
