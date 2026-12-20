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

function parseAmount(text: string): { amount: number; currency: Currency } | null {
  const patterns: [RegExp, Currency][] = [
    [/(?:THB|฿)\s*([\d,]+(?:\.\d{1,2})?)/i, "THB"],
    [/([\d,]+(?:\.\d{1,2})?)\s*(?:THB|บาท)/i, "THB"],
    [/(?:USD|US\$|\$)\s*([\d,]+(?:\.\d{1,2})?)/i, "USD"],
    [/([\d,]+(?:\.\d{1,2})?)\s*USD/i, "USD"],
  ];
  for (const [pattern, currency] of patterns) {
    const match = text.match(pattern);
    if (match) {
      const [whole, fraction = ""] = match[1].replace(/,/g, "").split(".");
      const amount = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
      if (Number.isSafeInteger(amount) && amount > 0) return { amount, currency };
    }
  }
  return null;
}

function parseCycle(text: string): { cycle: DiscoveryCycle; cycleInterval: number | null } | null {
  const everyMonths = text.match(/(?:every|ทุก)\s*(\d+)\s*(?:months?|เดือน)/i);
  if (everyMonths) return { cycle: "every_n_months", cycleInterval: Number(everyMonths[1]) };
  const everyYears = text.match(/(?:every|ทุก)\s*(\d+)\s*(?:years?|ปี)/i);
  if (everyYears) return { cycle: "every_n_years", cycleInterval: Number(everyYears[1]) };
  if (/\b(?:monthly|per month|\/\s?month|\/\s?mo)\b|รายเดือน/i.test(text)) return { cycle: "monthly", cycleInterval: null };
  if (/\b(?:annual|annually|yearly|per year|\/\s?year|\/\s?yr)\b|รายปี/i.test(text)) return { cycle: "annual", cycleInterval: null };
  if (/\b(?:weekly|per week|\/\s?week)\b|รายสัปดาห์/i.test(text)) return { cycle: "weekly", cycleInterval: null };
  return null;
}

function senderDisplayName(from: string): string | null {
  const named = from.match(/^\s*"?([^"<]+?)"?\s*</);
  if (named && named[1].trim()) return named[1].trim().replace(/\s+(?:via|from)\s+.*$/i, "");
  const address = from.match(/@([a-z0-9.-]+)/i);
  if (!address) return null;
  const parts = address[1].toLowerCase().split(".").filter((p) => !["mail", "email", "account", "billing", "no-reply", "noreply", "info", "com", "co", "th", "net", "io"].includes(p));
  return parts.length ? parts[parts.length - 1] : null;
}

/** Classifies what the message reports. Only successful payments become payment evidence. */
export function classifyEmailEvent(subject: string, text: string): EventKind {
  const all = `${subject}\n${text}`;
  if (/\brefund(?:ed)?\b|คืนเงิน/i.test(all)) return "refund";
  if (/payment\s+(?:failed|declined|was\s+unsuccessful|unsuccessful)|couldn'?t\s+(?:process|charge)|card\s+was\s+declined|ชำระเงินไม่สำเร็จ|ถูกปฏิเสธ/i.test(all)) {
    return "failed_charge";
  }
  if (/subscription\s+(?:has\s+been\s+)?cancel+ed|cancellation\s+(?:confirmed|confirmation)|membership\s+(?:has\s+been\s+)?cancel+ed|ยกเลิกการ(?:สมัคร|เป็น)สมาชิก(?:แล้ว|เรียบร้อย)/i.test(all)) {
    return "cancellation";
  }
  const paymentWords = /\breceipt\b|payment\s+(?:received|successful|confirmation|confirmed)|thank\s+you\s+for\s+your\s+(?:payment|purchase|order)|invoice\s+paid|you(?:'ve| have)\s+been\s+charged|ใบเสร็จ|ชำระเงิน(?:สำเร็จ|เรียบร้อย)/i;
  const promoWords = /%\s*off|special\s+offer|limited\s+time|promo(?:tion)?\b|\bdeal\b|upgrade\s+now|subscribe\s+now|ข้อเสนอพิเศษ|โปรโมชั่น|ส่วนลด/i;
  if (paymentWords.test(all) && parseAmount(all)) return "payment";
  if (promoWords.test(all)) return "promotion";
  return "unknown";
}

function labelled(lines: string[], labels: RegExp): string | null {
  for (const line of lines) {
    const match = line.match(new RegExp(`^(?:${labels.source})\\s*[:：#]\\s*(.+)$`, "i"));
    if (match && match[1].trim()) return match[1].trim();
  }
  return null;
}

const ITEM_LINE = /^(?:[-*•]\s*|item\s*[:：]\s*)(.+?)\s*(?:[:：—–-]\s*|\s{2,})((?:THB|฿|USD|US\$|\$)\s*[\d,]+(?:\.\d{1,2})?|[\d,]+(?:\.\d{1,2})?\s*(?:THB|บาท|USD))\s*(.*)$/i;

/**
 * Extracts the payment line items from one email. A message that bills several services
 * (an app store receipt, for example) returns one line item per service.
 */
export function parseEmailEvidence(message: EmailMessageInput): EmailLineItem[] {
  const lines = message.text
    .split(/\r?\n/)
    .map((line) => line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim())
    .filter(Boolean)
    .slice(0, 400);
  const eventKind = classifyEmailEvent(message.subject, lines.join("\n"));
  const merchantLine = labelled(lines, /merchant|service|provider|seller|ผู้ให้บริการ|บริการ/);
  const merchantName = (merchantLine ?? senderDisplayName(message.from))?.slice(0, 120) ?? null;
  const billingAccount = labelled(lines, /account|billing\s+account|billed\s+to|member|บัญชี/)?.slice(0, 120) ?? null;
  const plan = labelled(lines, /plan|แพ็กเกจ|แผน/)?.slice(0, 120) ?? null;
  const invoiceRef = labelled(lines, /(?:invoice|order|transaction|receipt)\s*(?:id|no\.?|number)?|เลขที่ใบเสร็จ|เลขที่รายการ/)
    ?.split(/\s+/)[0]
    ?.slice(0, 120) ?? null;
  const paidLabel = labelled(lines, /(?:payment|paid|charge|transaction)\s*(?:date|on)?|date|วันที่ชำระ|วันที่/);
  const paidOn = (paidLabel && parseEmailDate(paidLabel)) ?? parseEmailDate(message.receivedAt);
  const renewalLabel = labelled(lines, /next\s+(?:billing|payment|charge)\s+date|renews?\s+on|renewal\s+date|วันต่ออายุ|รอบบิลถัดไป/);
  const renewalDate = renewalLabel ? parseEmailDate(renewalLabel) : null;
  const trialLabel = labelled(lines, /(?:free\s+)?trial\s+ends?(?:\s+on)?|วันสิ้นสุดทดลอง/);
  const trialEndDate = trialLabel ? parseEmailDate(trialLabel) : null;
  const cycleLabel = labelled(lines, /billing\s+cycle|billing\s+period|cycle|รอบบิล/);
  const headerCycle = parseCycle(cycleLabel ?? "") ?? parseCycle(plan ?? "");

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
    return items.slice(0, 20).map((item, index) => {
      const cycle = parseCycle(item.rest) ?? headerCycle;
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
      };
    });
  }

  const totalLine = lines.find((line) => /^(?:total|amount(?:\s+paid|\s+charged)?|price|ยอดชำระ|ยอดรวม|จำนวนเงิน|รวมทั้งสิ้น)\b/i.test(line));
  const amount = parseAmount(totalLine ?? "") ?? (items[0] ? { amount: items[0].amount, currency: items[0].currency } : null);
  const cycle = headerCycle ?? parseCycle(totalLine ?? "");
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
    },
  ];
}
