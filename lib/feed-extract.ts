// Checks what a model read from a public page. A fact is used only when the page itself says it:
// each price, date, length and condition needs a quote that is on the page and holds the value.
import { isValidIsoDate } from "./cycles";
import { normalizeMerchantKey } from "./discovery";
import type { PlanBenefits, ProviderKind } from "./feed";
import { resolveProvider } from "./feed-catalog";

export const FEED_PROMPT_VERSION = "whatsubb-feed-v1";

export type SourceKind = "official" | "partner" | "news";
export type OfferType = "direct" | "intro" | "bundle" | "student" | "annual";

export type ExtractedItem = {
  kind: "news" | "plan_change" | "offer";
  headline: string;
  summary: string;
  whatChanged: string | null;
  affectedPlans: string[];
  publishedOn: string | null;
  effectiveOn: string | null;
  benefitsBefore: PlanBenefits | null;
  benefitsAfter: PlanBenefits | null;
  offer: ExtractedOffer | null;
};

export type ExtractedOffer = {
  offerType: OfferType;
  plan: string | null;
  seller: string;
  currency: "THB" | "USD";
  ongoingMinor: number | null;
  period: "monthly" | "annual" | null;
  promo: { amountMinor: number; basis: "total" | "per_month"; months: number } | null;
  upfrontMinor: number | null;
  contractMonths: number | null;
  taxIncluded: boolean | null;
  country: string | null;
  newSubscribersOnly: boolean | null;
  studentOnly: boolean;
  provider: { kind: ProviderKind; key: string; plans: string[] } | null;
  benefits: PlanBenefits;
  termsNote: string | null;
  validFrom: string | null;
  validUntil: string | null;
};

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One spacing and case for comparing quotes with a page. */
export const comparable = (text: string) =>
  text.normalize("NFKC").toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

const text = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const clean = value.normalize("NFC").replace(/\s+/g, " ").trim();
  return clean && clean.length <= max && !clean.includes("\0") ? clean : null;
};

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap((v) => text(v, 120) ?? []).slice(0, 20) : [];

/** "1,590", "79" or "149.50" as minor units. Anything else, a float included, is refused. */
export function parseAmount(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{1,3}(?:,\d{3})+|\d{1,8})(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  return Number(match[1].replace(/,/g, "")) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

const NUMBER_WORDS: Record<number, string[]> = {
  1: ["one", "หนึ่ง"], 2: ["two", "สอง"], 3: ["three", "สาม"], 4: ["four", "สี่"], 5: ["five", "ห้า"],
  6: ["six", "หก"], 12: ["twelve", "สิบสอง", "one year", "1 year", "1 ปี"], 24: ["two years", "2 years", "2 ปี"],
};

const numbersIn = (quote: string) =>
  [...quote.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, "")));

const holdsNumber = (quote: string, value: number) =>
  numbersIn(quote).includes(value) || (NUMBER_WORDS[value] ?? []).some((word) => quote.includes(word));

const MONTHS = [
  ["jan", "ม.ค.", "มกราคม"], ["feb", "ก.พ.", "กุมภาพันธ์"], ["mar", "มี.ค.", "มีนาคม"], ["apr", "เม.ย.", "เมษายน"],
  ["may", "พ.ค.", "พฤษภาคม"], ["jun", "มิ.ย.", "มิถุนายน"], ["jul", "ก.ค.", "กรกฎาคม"], ["aug", "ส.ค.", "สิงหาคม"],
  ["sep", "ก.ย.", "กันยายน"], ["oct", "ต.ค.", "ตุลาคม"], ["nov", "พ.ย.", "พฤศจิกายน"], ["dec", "ธ.ค.", "ธันวาคม"],
];

/** The quote must name the day and the month, in words or in numbers. */
function holdsDate(quote: string, iso: string): boolean {
  if (quote.includes(iso)) return true;
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  const numbers = [...quote.matchAll(/\d+/g)].map((m) => Number(m[0]));
  if (!numbers.includes(day)) return false;
  return MONTHS[month - 1].some((name) => quote.includes(name))
    || (/\d{1,2}[/.-]\d{1,2}/.test(quote) && numbers.includes(month));
}

function benefitsOf(value: unknown): PlanBenefits | null {
  if (!isObject(value)) return null;
  const benefits: PlanBenefits = {};
  for (const key of ["screens", "downloads", "storageGb"] as const) {
    const n = value[key];
    if (typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 100_000) benefits[key] = n;
  }
  for (const key of ["quality", "household"] as const) {
    const s = text(value[key], 80);
    if (s) benefits[key] = s;
  }
  if (typeof value.ads === "boolean") benefits.ads = value.ads;
  return Object.keys(benefits).length ? benefits : null;
}

/**
 * Turns one raw model item into typed facts with a list of problems. No problems means every fact
 * is supported by the page; anything else waits for a person. Null means it is not an item at all.
 */
export function validateItem(
  raw: unknown,
  source: { content: string; kind: SourceKind; publisher: string; country: string },
): { item: ExtractedItem; problems: string[] } | null {
  if (!isObject(raw)) return null;
  const kind = raw.kind;
  const headline = text(raw.headline, 160);
  const summary = text(raw.summary, 600);
  if ((kind !== "news" && kind !== "plan_change" && kind !== "offer") || !headline || !summary) return null;

  const page = comparable(source.content);
  const problems = new Set<string>();
  const quotes = new Map<string, string[]>();
  for (const entry of Array.isArray(raw.evidence) ? raw.evidence : []) {
    if (!isObject(entry) || typeof entry.field !== "string") continue;
    const quote = text(entry.quote, 500);
    if (quote) quotes.set(entry.field, [...(quotes.get(entry.field) ?? []), comparable(quote)]);
  }
  /** Checks that a quote for the field is on the page and holds the value. */
  const support = (field: string, holds: (quote: string) => boolean = () => true) => {
    const given = quotes.get(field) ?? [];
    if (!given.length) problems.add(`no_evidence:${field}`);
    else if (!given.some((quote) => quote.length >= 2 && page.includes(quote))) problems.add(`quote_not_on_page:${field}`);
    else if (!given.some((quote) => page.includes(quote) && holds(quote))) problems.add(`value_not_in_quote:${field}`);
  };
  const date = (field: string): string | null => {
    const value = raw[field];
    if (value === null || value === undefined || value === "") return null;
    if (typeof value !== "string" || !isValidIsoDate(value)) {
      problems.add(`invalid:${field}`);
      return null;
    }
    support(field, (quote) => holdsDate(quote, value));
    return value;
  };
  const amount = (field: string): number | null => {
    const value = raw[field];
    if (value === null || value === undefined || value === "") return null;
    const minor = parseAmount(value);
    if (minor === null) {
      problems.add(`invalid:${field}`);
      return null;
    }
    support(field, (quote) => holdsNumber(quote, minor / 100) || (minor === 0 && /\bfree\b|\bno (?:\w+ )?(?:fees?|charges?|costs?)\b|included|waived|ฟรี|ไม่มีค่า|ไม่เสียค่า/.test(quote)));
    return minor;
  };
  const months = (field: string): number | null => {
    const value = raw[field];
    if (value === null || value === undefined) return null;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 120) {
      problems.add(`invalid:${field}`);
      return null;
    }
    support(field, (quote) => holdsNumber(quote, value) || (value % 12 === 0 && /year|ปี/.test(quote) && holdsNumber(quote, value / 12)));
    return value;
  };

  // Words the model wrote are shown to people, so they carry no link and no number of its own.
  const written = [headline, summary, text(raw.whatChanged, 600) ?? "", text(raw.termsNote, 600) ?? ""].join(" ");
  if (/https?:|www\./i.test(written)) problems.add("link_in_text");
  const pageNumbers = new Set(numbersIn(page));
  if (numbersIn(comparable(written)).some((n) => !pageNumbers.has(n))) problems.add("unsupported_number");
  if (source.kind === "news") problems.add("news_only");

  const item: ExtractedItem = {
    kind,
    headline,
    summary,
    whatChanged: text(raw.whatChanged, 600),
    affectedPlans: texts(raw.affectedPlans),
    publishedOn: date("publishedOn"),
    effectiveOn: date("effectiveOn"),
    benefitsBefore: kind === "plan_change" ? benefitsOf(raw.benefitsBefore) : null,
    benefitsAfter: kind === "plan_change" ? benefitsOf(raw.benefitsAfter) : null,
    offer: null,
  };
  if (kind === "plan_change") {
    if (!item.whatChanged) problems.add("missing:whatChanged");
    support("whatChanged");
    for (const key of ["screens", "downloads", "storageGb"] as const) {
      for (const side of [item.benefitsBefore, item.benefitsAfter]) {
        const value = side?.[key];
        if (value !== undefined) support("whatChanged", (quote) => holdsNumber(quote, value));
      }
    }
  }
  if (kind === "offer") {
    const offerType = raw.offerType;
    const currency = raw.currency;
    if (offerType !== "direct" && offerType !== "intro" && offerType !== "bundle" && offerType !== "student" && offerType !== "annual")
      return null;
    if (currency !== "THB" && currency !== "USD") return null;
    const promoMinor = amount("promoAmount");
    const promoMonths = months("promoMonths");
    const promoBasis = raw.promoBasis === "total" || raw.promoBasis === "per_month" ? raw.promoBasis : null;
    const promoParts = [promoMinor, promoMonths, promoBasis].filter((v) => v !== null).length;
    if (promoParts !== 0 && promoParts !== 3) problems.add("incomplete_promotion");
    const ongoingMinor = amount("ongoingAmount");
    if (ongoingMinor === null && promoMinor === null) problems.add("no_price");
    if (typeof raw.newSubscribersOnly === "boolean") support("newSubscribersOnly");
    if (raw.studentOnly === true) support("studentOnly");
    if (typeof raw.taxIncluded === "boolean") support("taxIncluded");
    let provider: ExtractedOffer["provider"] = null;
    if (raw.providerKind === "mobile" || raw.providerKind === "internet" || raw.providerKind === "membership") {
      const name = text(raw.providerName, 120);
      const key = name && resolveProvider(name, raw.providerKind);
      if (key) provider = { kind: raw.providerKind, key, plans: texts(raw.providerPlans) };
      else problems.add("unknown_provider");
      support("providerName");
    } else if (offerType === "bundle") problems.add("unknown_provider");
    const validFrom = date("validFrom");
    const validUntil = date("validUntil");
    if (validFrom && validUntil && validFrom > validUntil) problems.add("invalid:validUntil");
    item.offer = {
      offerType,
      plan: text(raw.plan, 120),
      seller: text(raw.seller, 120) ?? source.publisher,
      currency,
      ongoingMinor,
      period: raw.period === "monthly" || raw.period === "annual" ? raw.period : null,
      promo: promoParts === 3 ? { amountMinor: promoMinor!, basis: promoBasis!, months: promoMonths! } : null,
      upfrontMinor: amount("upfrontAmount"),
      contractMonths: months("contractMonths"),
      taxIncluded: typeof raw.taxIncluded === "boolean" ? raw.taxIncluded : null,
      country: source.country,
      newSubscribersOnly: typeof raw.newSubscribersOnly === "boolean" ? raw.newSubscribersOnly : null,
      studentOnly: raw.studentOnly === true,
      provider,
      benefits: benefitsOf(raw.benefits) ?? {},
      termsNote: text(raw.termsNote, 600),
      validFrom,
      validUntil: validFrom && validUntil && validFrom > validUntil ? null : validUntil,
    };
  }
  return { item, problems: [...problems].sort() };
}

/**
 * One key per real-world event or offer. A price is left out of an offer's key on purpose, so a
 * new price updates the offer; repeated coverage of one change shares its key.
 */
export function eventKey(serviceKey: string, item: ExtractedItem): string {
  const plans = (names: readonly string[]) => names.map(normalizeMerchantKey).sort().join("+") || "all";
  if (item.offer) {
    const o = item.offer;
    return ["offer", serviceKey, normalizeMerchantKey(o.seller), o.plan ? normalizeMerchantKey(o.plan) : "any", o.offerType,
      o.period ?? "-", o.provider ? `${o.provider.kind}.${o.provider.key}.${plans(o.provider.plans)}` : "-"].join("|").slice(0, 300);
  }
  if (item.effectiveOn) return ["change", serviceKey, plans(item.affectedPlans), item.effectiveOn].join("|").slice(0, 300);
  return ["news", serviceKey, item.publishedOn ?? "-", normalizeMerchantKey(item.headline)].join("|").slice(0, 300);
}
