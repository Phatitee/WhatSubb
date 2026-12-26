// Turns one email into payment evidence. The email is untrusted data: this parser reads
// labelled fields only and never acts on anything the text asks for.
import { isValidIsoDate } from "./cycles";
import {
  maskAccount,
  type Currency,
  type DiscoveryCycle,
  type EventKind,
} from "./discovery";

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
  /** True when the email carries explicit recurring/subscription/utility-bill wording tied to the charge. */
  recurringSignal: boolean;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  "ม.ค.": 1, "ก.พ.": 2, "มี.ค.": 3, "เม.ย.": 4, "พ.ค.": 5, "มิ.ย.": 6, "ก.ค.": 7, "ส.ค.": 8, "ก.ย.": 9, "ต.ค.": 10, "พ.ย.": 11, "ธ.ค.": 12,
};

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function toIso(year: number, month: number, day: number): string | null {
  const y = year >= 2400 ? year - 543 : year;
  const iso = `${y}-${pad(month)}-${pad(day)}`;
  return isValidIsoDate(iso) ? iso : null;
}

export function parseEmailDate(text: string): string | null {
  const iso = text.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return toIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const dmy = text.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (dmy) return toIso(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
  const mdy = text.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (mdy) {
    const month = MONTHS[mdy[1].slice(0, mdy[1].toLowerCase() === "sept" ? 4 : 3).toLowerCase()];
    if (month) return toIso(Number(mdy[3]), month, Number(mdy[2]));
  }
  const dmyText = text.match(/\b(\d{1,2})\s+([A-Za-z]{3,9}|[ก-๙]{1,3}\.[ก-๙]{1,2}\.)\s+(\d{4})\b/);
  if (dmyText) {
    const key = /^[A-Za-z]/.test(dmyText[2]) ? dmyText[2].slice(0, 3).toLowerCase() : dmyText[2];
    const month = MONTHS[key];
    if (month) return toIso(Number(dmyText[3]), month, Number(dmyText[1]));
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
  if (/\b(?:monthly|per month|\/\s?month|\/\s?mo)\b|รายเดือน|ประจำเดือน/i.test(text)) return { cycle: "monthly", cycleInterval: null };
  if (/\b(?:annual|annually|yearly|per year|\/\s?year|\/\s?yr)\b|รายปี|ประจำปี/i.test(text)) return { cycle: "annual", cycleInterval: null };
  if (/\b(?:weekly|per week|\/\s?week)\b|รายสัปดาห์/i.test(text)) return { cycle: "weekly", cycleInterval: null };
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
  /^(?:©|copyright\b|all\s+rights\s+reserved\b|you(?:'re| are)?\s+receiv(?:ing|ed)\s+this\s+e?-?mail\b|this\s+(?:e?-?mail|message)\s+was\s+sent\s+to\b|to\s+unsubscribe\b|unsubscribe\b|manage\s+(?:your\s+)?(?:e?-?mail|notification|communication|marketing|subscription)\s+preferences\b|update\s+(?:your\s+)?(?:e?-?mail|communication|subscription)\s+preferences\b|หากไม่ต้องการรับอีเมล|ยกเลิกการรับข่าวสาร|จัดการการตั้งค่าอีเมล|ตั้งค่าการรับอีเมล|อีเมลนี้ส่งโดยระบบอัตโนมัติ\s*กรุณาอย่าตอบกลับ)/i;

/** Boilerplate lines (menus, email/newsletter preferences, unsubscribe links) that never prove a recurring bill. */
const BOILERPLATE_LINE =
  /\b(?:unsubscribe|opt[\s-]?out|mailing\s+list|email\s+preferences|notification\s+preferences|communication\s+preferences|subscription\s+preferences|email\s+subscriptions?|newsletter\s+subscriptions?)\b|subscribe\s+to\s+(?:our\s+)?(?:newsletter|updates|blog|deals|offers|mailing\s+list)|ยกเลิกการรับข่าวสาร|สมัครรับข่าวสาร|ตั้งค่าการรับอีเมล|จัดการการรับข่าวสาร/i;

/** Navigation bars like `Home | Orders | Subscriptions | Help`. */
const NAV_MENU_WORD = /\b(?:home|orders?|subscriptions?|account|help|support|privacy|terms|contact|settings|shop|deals|unsubscribe|preferences)\b|หน้าหลัก|ช่วยเหลือ|ตั้งค่า|ความเป็นส่วนตัว|เงื่อนไข/i;

function isNavMenuLine(line: string): boolean {
  const parts = line.split(/\s*[|•·]\s*/).filter(Boolean);
  if (parts.length < 3) return false;
  const shortNavCount = parts.filter((part) => part.length <= 28 && NAV_MENU_WORD.test(part)).length;
  return shortNavCount >= 2;
}

/** Promotional banners and upsell ads inside an email (e.g. a GrabUnlimited advert in a ride receipt). */
const PROMO_AD_LINE =
  /%\s*off\b|\b(?:special\s+offer|limited[\s-]time|promo(?:tion|tional)?|coupon|voucher|cashback)\b|\b(?:subscribe\s+now|subscribe\s+to\b|upgrade\s+(?:now|today|to)\b|switch\s+to\s+(?:annual|yearly|monthly)\b|try\s+.{0,40}\s+free\b|start\s+(?:your\s+)?free\s+trial\b|join\s+.{0,30}\s+(?:today|now|for)\b|get\s+(?:unlimited|free\s+delivery)|free\s+delivery|ride\s+discounts?|member\s+discounts?|exclusive\s+(?:perks|deals|benefits|offers)|for\s+only\b|starting\s+at\b|as\s+low\s+as\b|save\s+(?:more|up\s+to|\d+%)\b|unlock\s+.{0,30}\s+(?:benefits|perks|discounts|savings))\b|(?:ข้อเสนอพิเศษ|โปรโมชั่น|โปรโมชัน|ส่วนลดพิเศษ|สมัครวันนี้|สมัครเลย|ประหยัดเพิ่ม|ประหยัดสูงสุด|รับสิทธิ์พิเศษ|อัปเกรดเลย|ส่งฟรีไม่จำกัด|ฟรีค่าส่ง|รับส่วนลด|เริ่มต้นเพียง|เพียง\s*[\d,.]+\s*(?:บาท|THB))/i;

const TRIAL_END_EXCLUSION = /\b(?:trial\s+ends?|end(?:s|ing)?\s+on)\b|วันสิ้นสุดทดลอง|สิ้นสุด(?:ช่วง)?ทดลอง/i;

function isPromoAdLine(line: string): boolean {
  if (TRIAL_END_EXCLUSION.test(line)) return false;
  if (PROMO_AD_LINE.test(line)) return true;
  if (/ทดลองใช้ฟรี/i.test(line) && !/สิ้นสุด/.test(line)) return true;
  return false;
}

/** Strips footers, menus, unsubscribe/preference lines and promotional ads from email lines. */
function billingLines(lines: readonly string[]): string[] {
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (i >= 2 && FOOTER_START.test(line)) break;
    if (FOOTER_START.test(line) || BOILERPLATE_LINE.test(line) || isNavMenuLine(line) || isPromoAdLine(line)) {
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
  /\be?-?receipt\b|payment\s+(?:received|successful|confirmation|confirmed|processed|complete(?:d)?)|thank\s+you\s+for\s+your\s+(?:payment|purchase|order|subscription|renewal)|(?:invoice\s+paid|paid\s+invoice)|(?:you(?:'ve| have)|has\s+been|was)\s+(?:been\s+)?charged|charged\s+to\s+your|amount\s+paid|has\s+been\s+renewed|(?:subscription|membership)\s+renewed|auto-?renewed|renewal\s+confirmation|ใบเสร็จ|ชำระ(?:เงิน|ค่าบริการ|ยอด)?(?:สำเร็จ|เรียบร้อย|แล้ว)|ได้รับ(?:การ)?ชำระ(?:เงิน|ค่าบริการ)|หัก(?:บัญชี|เงิน|บัตร)(?:อัตโนมัติ)?(?:สำเร็จ|เรียบร้อย)|ตัด(?:เงิน|บัตร|ยอด)(?:อัตโนมัติ)?(?:สำเร็จ|เรียบร้อย)|ต่ออายุ(?:สมาชิก|แพ็กเกจ|บริการ)(?:สำเร็จ|เรียบร้อย|แล้ว)/i;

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
  if (PAYMENT_WORDS.test(billingAll) && parseAmount(billingAll)) return "payment";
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

/** Reads `Label: value` or neighbouring-line `Label\nvalue` when `validate(next)` accepts the value. */
function labelledOrNext<T>(
  lines: readonly string[],
  labels: RegExp,
  parse: (value: string) => T | null,
): T | null {
  const inline = labelled(lines, labels);
  if (inline) {
    const parsed = parse(inline);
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

const PRIMARY_TOTAL_SOURCE =
  "(?:grand\\s+|net\\s+)?total(?:\\s+(?:paid|charged|amount|due|billed))?|amount\\s+(?:paid|charged|billed|due)|payment\\s+amount|charge\\s+amount|ยอดชำระ(?:ทั้งสิ้น|สุทธิ)?|ยอดรวม(?:ทั้งสิ้น|สุทธิ)?|ยอดเงินที่ชำระ|จำนวนเงินที่ชำระ|รวมทั้งสิ้น|รวมสุทธิ|ราคารวม";

const SECONDARY_TOTAL_SOURCE = "total\\s+price|amount|price|จำนวนเงิน(?:ทั้งสิ้น|สุทธิ)?";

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
 * where the label and the number appear on neighbouring lines. Returns null if no total
 * is found or if multiple total lines disagree (never guesses between competing amounts).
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
  return null;
}

/** Explicit recurring, membership, or recurring utility-bill wording tied to the charge (not footers/ads). */
const RECURRING_WORDING =
  /\bsubscription\b(?!\s+preferences\b)|\b(?:auto-?renew(?:al|s|ed|ing)?|renews?\s+(?:automatically|every|on|monthly|annually|yearly|weekly)|automatic\s+(?:renewal|billing|payment)|auto-?pay|recurring\s+(?:payment|charge|bill|billing|plan|invoice))\b|\b(?:billing\s+cycle|billing\s+period|next\s+(?:billing|payment|charge)\s+date|renewal\s+date|trial\s+ends?)\b|\bmembership\s+(?:fee|payment|receipt|renewal|plan|billing|invoice|charge)\b|\b(?:monthly|annual|yearly|weekly|paid|plus|pro|premium|family|individual)\s+membership\b|\byour\s+(?:[a-z0-9+]+\s+){0,3}membership\b|\b(?:monthly|annual|yearly|weekly)\s+(?:plan|bill|statement|charge|fee|service)\b|\bbilled\s+(?:monthly|annually|yearly|weekly)\b|\b(?:utility|electric(?:ity)?|water|phone|mobile|internet|broadband|fiber|fibre|postpaid)\s+(?:bill|statement|service\s+charge|invoice)\b|\b(?:insurance\s+(?:premium|renewal|policy\s+renewal)|policy\s+renewal|monthly\s+rent|rent\s+(?:bill|invoice|receipt|payment))\b|ค่าสมาชิก|ต่ออายุ(?:สมาชิก|แพ็กเกจ|บริการ|อัตโนมัติ)|การสมัครสมาชิก|บิลสมาชิก|รอบบิล|รอบการเรียกเก็บ|วันต่ออายุ|ตัด(?:เงิน|บัตร|ยอด)อัตโนมัติ|หักบัญชีอัตโนมัติ|เรียกเก็บ(?:เงิน)?อัตโนมัติ|ชำระอัตโนมัติ|วันสิ้นสุดทดลอง|ทดลองใช้.*สิ้นสุด|(?:แพ็กเกจ|ค่าบริการ|บิล|แผน|สมาชิก)(?:แบบ)?(?:รายเดือน|รายปี|รายสัปดาห์|รายไตรมาส|ประจำเดือน|ประจำปี)|ใบแจ้ง(?:ค่าบริการ|ยอดค่าบริการ|หนี้ค่าบริการ)|ค่าบริการโทรศัพท์|ค่าโทรศัพท์(?:รายเดือน)?|ค่ามือถือ|ค่าอินเทอร์เน็ต|ค่าเน็ตบ้าน|ค่าไฟฟ้า|ค่าไฟประจำเดือน|ค่าน้ำประปา|ค่าส่วนกลาง|ค่าเช่า(?:ห้อง|บ้าน|คอนโด|รายเดือน)?|เบี้ยประกัน|ต่ออายุกรมธรรม์/i;

function hasRecurringWording(subject: string, lines: readonly string[]): boolean {
  if (!isPromoAdLine(subject) && !BOILERPLATE_LINE.test(subject) && RECURRING_WORDING.test(subject)) {
    return true;
  }
  return lines.some((line) => RECURRING_WORDING.test(line));
}

function inferUnambiguousBodyCycle(subject: string, lines: readonly string[]): { cycle: DiscoveryCycle; cycleInterval: number | null } | null {
  const candidates = new Map<string, { cycle: DiscoveryCycle; cycleInterval: number | null }>();
  const sources = [
    ...(!isPromoAdLine(subject) && !BOILERPLATE_LINE.test(subject) ? [subject] : []),
    ...lines.filter((line) => RECURRING_WORDING.test(line)),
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
    .replace(/\s*\((?:monthly|annual|annually|yearly|weekly|รายเดือน|รายปี|รายสัปดาห์)\)\s*/gi, " ")
    .replace(/\s+\b(?:monthly|annual|annually|yearly|weekly)\b\s*$/i, "")
    .replace(/\s*(?:รายเดือน|รายปี|รายสัปดาห์)\s*$/i, "")
    .trim();
}

/**
 * Resolves a more specific product name for platform memberships (for example,
 * "GrabUnlimited" or "Upwork Freelancer Plus") so a subscription does not share
 * a merchant key with unrelated one-off orders from the same platform sender.
 */
function resolveMerchantName(input: {
  merchantLine: string | null;
  from: string;
  subject: string;
  plan: string | null;
  recurringSignal: boolean;
}): string | null {
  if (input.merchantLine) return input.merchantLine.slice(0, 120);
  const sender = senderDisplayName(input.from);
  if (!sender) return null;
  if (input.recurringSignal) {
    const senderPattern = new RegExp(`^(${escapeRegExp(sender)}[\\p{L}\\p{N}+' -]{1,50})`, "iu");
    if (input.plan) {
      const cleanedPlan = stripCycleWords(input.plan);
      if (senderPattern.test(cleanedPlan) && cleanedPlan.length > sender.length) {
        return cleanedPlan.slice(0, 120);
      }
    }
    const subjectMatch = input.subject.match(
      new RegExp(`\\b(${escapeRegExp(sender)}[\\p{L}\\p{N}+'-]*(?:\\s+[\\p{L}\\p{N}+'-]+){0,3})\\s+(?:subscription|membership|plan)\\b`, "iu"),
    );
    if (subjectMatch) {
      const candidate = stripCycleWords(subjectMatch[1]);
      if (candidate.length > sender.length) return candidate.slice(0, 120);
    }
  }
  return sender.slice(0, 120);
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
  const invoiceRef = labelled(lines, /(?:invoice|order|transaction|receipt)\s*(?:id|no\.?|number)?|เลขที่ใบเสร็จ|เลขที่รายการ/)
    ?.split(/\s+/)[0]
    ?.slice(0, 120) ?? null;
  const paidOn =
    labelledOrNext(lines, /(?:payment|paid|charge|transaction)\s*(?:date|on)?|date\s+paid|date|วันที่ชำระ|วันที่/, parseEmailDate) ??
    parseEmailDate(message.receivedAt);
  const renewalDate = labelledOrNext(
    lines,
    /next\s+(?:billing|payment|charge)\s+date|renews?\s+on|renewal\s+date|วันต่ออายุ|รอบบิลถัดไป/,
    parseEmailDate,
  );
  const trialEndDate = labelledOrNext(
    lines,
    /(?:free\s+)?trial\s+ends?(?:\s+on)?|วันสิ้นสุดทดลอง/,
    parseEmailDate,
  );
  const headerCycle =
    labelledOrNext(lines, /billing\s+cycle|billing\s+period|cycle|รอบบิล/, parseCycle) ??
    parseCycle(plan ?? "");

  const items: { name: string; amount: number; currency: Currency; rest: string }[] = [];
  for (const line of lines) {
    const match = line.match(ITEM_LINE);
    if (!match) continue;
    const parsed = parseAmount(match[2]);
    if (!parsed) continue;
    items.push({ name: match[1].trim().slice(0, 120), amount: parsed.amount, currency: parsed.currency, rest: match[3] ?? "" });
  }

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
    const headerRecurring = Boolean(headerCycle || renewalDate || trialEndDate || hasRecurringWording(message.subject, []));
    return items.slice(0, 20).map((item, index) => {
      const cycle = parseCycle(item.rest) ?? headerCycle;
      const recurringSignal = Boolean(
        cycle || headerRecurring || RECURRING_WORDING.test(`${item.name} ${item.rest}`),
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

  const totalExtracted = extractTotalAmount(lines);
  const amount = totalExtracted
    ? { amount: totalExtracted.amount, currency: totalExtracted.currency }
    : items[0]
      ? { amount: items[0].amount, currency: items[0].currency }
      : null;
  const cycle = headerCycle ?? totalExtracted?.cycleHint ?? inferUnambiguousBodyCycle(message.subject, lines);
  const recurringSignal = Boolean(
    cycle || renewalDate || trialEndDate || hasRecurringWording(message.subject, lines),
  );
  const merchantName = resolveMerchantName({
    merchantLine,
    from: message.from,
    subject: message.subject,
    plan,
    recurringSignal,
  });

  return [
    {
      ...base,
      lineItemKey: "",
      merchantName,
      plan,
      amountInMinorUnits: amount?.amount ?? null,
      currency: amount?.currency ?? null,
      cycle: cycle?.cycle ?? null,
      cycleInterval: cycle?.cycleInterval ?? null,
      recurringSignal,
    },
  ];
}
