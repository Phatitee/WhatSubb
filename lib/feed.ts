// Rules behind Feed: what counts as an increased bill (O-08), who can take an offer, how plans
// differ and which card comes first. Deterministic and free of account data beyond its inputs.
import type { Bill } from "./bills";
import { advanceDueDate } from "./cycles";
import { normalizeMerchantKey } from "./discovery";
import type { Locale } from "./i18n";

export const FEED_TABS = ["for_you", "explore", "saved"] as const;
export type FeedTab = (typeof FEED_TABS)[number];
export const FEED_FILTERS = ["all", "deals", "news", "insights", "tips"] as const;
export type FeedFilter = (typeof FEED_FILTERS)[number];

/** One recorded payment of a bill. `refunded` is set when a refund is on record for it. */
export type ConfirmedCharge = {
  id: string;
  amountInMinorUnits: number;
  currency: Bill["currency"];
  dueDate: string | null;
  paidOn: string;
  recordedAt: string;
  refunded: boolean;
};

export type PriceIncrease = {
  paymentId: string;
  oldMinor: number;
  newMinor: number;
  deltaMinor: number;
  currency: Bill["currency"];
  oldDate: string;
  newDate: string;
};

const FIXED_PRICE_CYCLES = new Set<Bill["cycle"]>([
  "monthly", "annual", "weekly", "every_n_months", "every_n_years",
]);

/**
 * The latest charge against the one before it, when the two are comparable: same bill and
 * currency, due dates exactly one billing period apart, no refund, no change of plan. Anything
 * else returns null, because a wrong "your bill increased" is worse than none. An increase says
 * nothing about why: only an official announcement can say the provider raised its price.
 */
export function detectPriceIncrease(
  bill: Bill,
  charges: readonly ConfirmedCharge[],
  context: { planChangedAt?: string | null } = {},
): PriceIncrease | null {
  if (!FIXED_PRICE_CYCLES.has(bill.cycle)) return null;
  const [newer, older] = [...charges].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
  if (!newer?.dueDate || !older?.dueDate) return null;
  if (newer.refunded || older.refunded || newer.currency !== older.currency) return null;
  if (newer.currency !== bill.currency) return null;
  if (advanceDueDate(bill, older.dueDate) !== newer.dueDate) return null;
  if (context.planChangedAt && context.planChangedAt >= older.recordedAt) return null;
  const deltaMinor = newer.amountInMinorUnits - older.amountInMinorUnits;
  if (deltaMinor <= 0) return null;
  return {
    paymentId: newer.id,
    oldMinor: older.amountInMinorUnits,
    newMinor: newer.amountInMinorUnits,
    deltaMinor,
    currency: newer.currency,
    oldDate: older.dueDate,
    newDate: newer.dueDate,
  };
}

export type ProviderKind = "mobile" | "internet" | "membership";

export type EligibilityRule = {
  country: string | null;
  /** Null when the source does not say who can take the offer. */
  newSubscribersOnly: boolean | null;
  studentOnly: boolean;
  /** The customer must hold this provider, and one of `plans` when any are listed. */
  provider: { kind: ProviderKind; key: string; plans: string[] } | null;
};

/** Answers from Feed settings. Null means not answered; "none" means the user has no such provider. */
export type FeedProfile = {
  country: string;
  mobileProvider: string | null;
  internetProvider: string | null;
  internetPlan: string | null;
  internetMonthlyMinor: number | null;
  memberships: string[];
  student: boolean | null;
  /** Past membership per service, asked apart from what the user pays for now. */
  priorServices: Record<string, boolean>;
};

export type MissingAnswer =
  | "prior_membership" | "mobile_provider" | "internet_provider" | "internet_plan"
  | "membership" | "student" | "offer_terms";
export type IneligibleReason = "country" | "current_subscriber" | "past_subscriber" | "provider" | "plan" | "not_student";

export type Eligibility = {
  outcome: "eligible" | "check" | "ineligible";
  missing: MissingAnswer[];
  reasons: IneligibleReason[];
};

const samePlan = (a: string, b: string) => normalizeMerchantKey(a) === normalizeMerchantKey(b);

export function evaluateEligibility(
  rule: EligibilityRule,
  profile: FeedProfile,
  service: { serviceKey: string; tracked: boolean },
): Eligibility {
  const missing: MissingAnswer[] = [];
  const reasons: IneligibleReason[] = [];
  if (rule.country && rule.country !== profile.country) reasons.push("country");
  if (rule.newSubscribersOnly === null) missing.push("offer_terms");
  if (rule.newSubscribersOnly) {
    if (service.tracked) reasons.push("current_subscriber");
    else {
      const prior = profile.priorServices[service.serviceKey];
      if (prior === undefined) missing.push("prior_membership");
      else if (prior) reasons.push("past_subscriber");
    }
  }
  if (rule.studentOnly) {
    if (profile.student === null) missing.push("student");
    else if (!profile.student) reasons.push("not_student");
  }
  if (rule.provider) {
    const { kind, key, plans } = rule.provider;
    if (kind === "membership") {
      if (!profile.memberships.includes(key)) missing.push("membership");
    } else {
      const held = kind === "mobile" ? profile.mobileProvider : profile.internetProvider;
      if (held === null) missing.push(kind === "mobile" ? "mobile_provider" : "internet_provider");
      else if (held !== key) reasons.push("provider");
      else if (plans.length > 0) {
        if (kind === "mobile") missing.push("offer_terms");
        else if (profile.internetPlan === null) missing.push("internet_plan");
        else if (!plans.some((plan) => samePlan(plan, profile.internetPlan!))) reasons.push("plan");
      }
    }
  }
  if (reasons.length) return { outcome: "ineligible", missing: [], reasons };
  return { outcome: missing.length ? "check" : "eligible", missing, reasons };
}

export type PlanBenefits = {
  screens?: number;
  quality?: string;
  ads?: boolean;
  downloads?: number;
  storageGb?: number;
  household?: string;
};

export type BenefitDifference = { key: keyof PlanBenefits; from: string; to: string; worse: boolean };

const QUALITY = ["sd", "480p", "720p", "hd", "1080p", "fullhd", "4k", "uhd"];
const qualityRank = (value: string) => QUALITY.indexOf(value.toLowerCase().replace(/[^a-z0-9]/g, ""));
const benefitText = (key: keyof PlanBenefits, value: string | number | boolean, locale: Locale) =>
  key === "ads"
    ? locale === "th"
      ? value
        ? "มีโฆษณา"
        : "ไม่มีโฆษณา"
      : value
        ? "With ads"
        : "No ads"
    : String(value);

/** Differences in what a plan includes. Plans are equivalent only when both are known and equal. */
export function compareBenefits(from: PlanBenefits, to: PlanBenefits, locale: Locale = "en") {
  const differences: BenefitDifference[] = [];
  let known = 0;
  let unknown = 0;
  for (const key of ["screens", "quality", "ads", "downloads", "storageGb", "household"] as const) {
    const a = from[key];
    const b = to[key];
    if (a === undefined && b === undefined) continue;
    if (a === undefined || b === undefined) {
      unknown += 1;
      continue;
    }
    known += 1;
    if (a === b) continue;
    const worse = typeof a === "number" && typeof b === "number"
      ? b < a
      : key === "ads"
        ? b === true
        : key === "quality" && qualityRank(String(a)) > qualityRank(String(b));
    differences.push({ key, from: benefitText(key, a, locale), to: benefitText(key, b, locale), worse });
  }
  return {
    downgrade: differences.some((d) => d.worse),
    equivalent: known > 0 && unknown === 0 && differences.length === 0,
    differences,
  };
}

/**
 * The best total from offers that can be taken together. Two offers that replace the same bill
 * exclude each other, so a bill is never saved twice.
 */
export function combineSavings(
  offers: readonly { id: string; savesMinor: number; replaces: readonly string[] }[],
): { totalMinor: number; ids: string[] } {
  // The largest savings decide the total, so a long list is cut rather than searched in full.
  const candidates = offers.filter((o) => o.savesMinor > 0 && o.replaces.length > 0)
    .sort((a, b) => b.savesMinor - a.savesMinor || a.id.localeCompare(b.id)).slice(0, 14);
  let best = { totalMinor: 0, ids: [] as string[] };
  const visit = (index: number, used: ReadonlySet<string>, totalMinor: number, ids: string[]) => {
    if (totalMinor > best.totalMinor) best = { totalMinor, ids };
    for (let i = index; i < candidates.length; i += 1) {
      const offer = candidates[i];
      if (offer.replaces.some((bill) => used.has(bill))) continue;
      visit(i + 1, new Set([...used, ...offer.replaces]), totalMinor + offer.savesMinor, [...ids, offer.id]);
    }
  };
  visit(0, new Set(), 0, []);
  return best;
}

export type OfferStatus = "active" | "expired" | "upcoming";

/** Read-time validity, so an offer ends on its date even when no job has run since. */
export function offerStatus(
  window: { validFrom: string | null; validUntil: string | null },
  today: string,
): OfferStatus {
  if (window.validUntil && window.validUntil < today) return "expired";
  if (window.validFrom && window.validFrom > today) return "upcoming";
  return "active";
}

/** Lower shows first. */
export const FEED_PRIORITY = { change: 0, overlap: 1, savings: 2, offer: 3, news: 4 } as const;

export function rankFeed<T extends { id: string; priority: number; date: string | null; publishedOn: string | null }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) =>
    a.priority - b.priority
    || (a.date ?? "9999").localeCompare(b.date ?? "9999")
    || (b.publishedOn ?? "").localeCompare(a.publishedOn ?? "")
    || a.id.localeCompare(b.id));
}

const normalizeServiceName = (name: string) => normalizeMerchantKey(name.replace(/\+/g, " plus "));

/** The service a bill is for, from its name or logo. A price never identifies a service or plan. */
export function matchServiceKey(
  bill: { name: string; logo?: string | null },
  serviceKeys: readonly string[],
): string | null {
  const name = normalizeServiceName(bill.name);
  const byName = serviceKeys.filter((key) => name.startsWith(key)).sort((a, b) => b.length - a.length)[0];
  if (byName) return byName;
  const slug = bill.logo?.startsWith("si:") ? bill.logo.slice(3) : null;
  return slug && serviceKeys.includes(slug) ? slug : null;
}
