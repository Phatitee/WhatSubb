// What /api/v1/feed returns. Shared by the API and the web app.
import type { Bill } from "./bills";
import type { BenefitDifference, FeedFilter, FeedTab, MissingAnswer, OfferStatus, PriceIncrease } from "./feed";
import type { CatalogEntry } from "./feed-catalog";
import type { OfferType } from "./feed-extract";
import type { OfferComparison, ScenarioPreview } from "./scenario";

export type FeedItemType =
  | "bill_increase" | "official_price" | "plan_change" | "news" | "included_benefit" | "offer" | "tip" | "what_if";

/** What the user can still tell us. "plan" asks for the exact plan of the matching bill. */
export type FeedQuestion = MissingAnswer | "plan" | "internet_price";

export type FeedItem = {
  id: string;
  type: FeedItemType;
  category: Exclude<FeedFilter, "all">;
  service: { key: string; name: string; logo: string | null };
  headline: string;
  summary: string;
  date: { kind: "effective" | "until" | "published" | "charged" | "due"; value: string } | null;
  /** Why this card is here, in one sentence. */
  why: string;
  match: "possible_overlap" | "check" | "eligible" | "ineligible" | null;
  status: OfferStatus | null;
  stale: boolean;
  sample: boolean;
  saved: boolean;
  hidden: boolean;
  billId: string | null;
  /** Who can take an offer and on what terms, in short labels. */
  conditions: string[];
  /** The next thing to ask on this card, if an answer would settle it. */
  question: FeedQuestion | null;
};

export type FeedPage = {
  tab: FeedTab;
  /** Set when For You had nothing of its own and shows Explore instead. */
  fallback: "no_bills" | "no_matches" | null;
  items: FeedItem[];
  nextCursor: string | null;
  lastCheckedAt: string | null;
  stale: boolean;
  market: { key: string; name: string; covered: boolean };
  /** Estimate from offers that can be taken together. Null when there is none. */
  estimatedSavings: { currency: Bill["currency"]; next12Months: number; itemIds: string[] } | null;
};

export type FeedOfferDetail = {
  offerType: OfferType;
  plan: string | null;
  seller: string;
  currency: Bill["currency"];
  ongoingMinor: number | null;
  period: "monthly" | "annual" | null;
  promo: { amountMinor: number; basis: "total" | "per_month"; months: number } | null;
  upfrontMinor: number | null;
  contractMonths: number | null;
  taxIncluded: boolean | null;
  newSubscribersOnly: boolean | null;
  studentOnly: boolean;
  provider: { name: string; plans: string[] } | null;
  termsNote: string | null;
  validFrom: string | null;
  validUntil: string | null;
  /** Null once the offer has ended or its page could not be confirmed for a week. */
  url: string | null;
};

export type FeedItemDetail = FeedItem & {
  whatChanged: string | null;
  affectedPlans: string[];
  publishedOn: string | null;
  effectiveOn: string | null;
  source: { name: string; url: string; kind: "official" | "partner" | "news" } | null;
  lastCheckedAt: string | null;
  benefits: { differences: BenefitDifference[]; downgrade: boolean; equivalent: boolean } | null;
  offer: FeedOfferDetail | null;
  comparison: (OfferComparison & { items: { label: string; amountInMinorUnits: number; currency: Bill["currency"] }[] }) | null;
  increase: (PriceIncrease & { announcement: { id: string; headline: string } | null }) | null;
  /** What it means for the user's own bill, when that is known. */
  impact: string | null;
  bill: { id: string; name: string; plan: string | null } | null;
  questions: FeedQuestion[];
  reasons: string[];
  planOptions: string[];
};

export type FeedPreferences = {
  country: string;
  mobileProvider: string | null;
  internetProvider: string | null;
  internetPlan: string | null;
  internetMonthlyMinor: number | null;
  memberships: string[];
  student: boolean | null;
  priorServices: Record<string, boolean>;
  /** False until the user has saved an answer. */
  answered: boolean;
};

export type FeedPreferenceOptions = {
  countries: readonly CatalogEntry[];
  mobile: readonly CatalogEntry[];
  internet: readonly CatalogEntry[];
  memberships: readonly CatalogEntry[];
};

export type ScenarioRequest = {
  subscriptionId: string;
  offerId?: string;
  target?: { amountInMinorUnits: number; period: "monthly" | "annual" };
  terms?: { noticeDays?: number; contractEndDate?: string; exitFeeMinor?: number };
};

export type ScenarioResponse = ScenarioPreview & {
  bill: { id: string; name: string; plan: string | null; logo: string | null; currency: Bill["currency"] };
  offer: { id: string; headline: string; downgrade: boolean; equivalent: boolean } | null;
};

/**
 * True when external source copy (article headline/summary/changes/terms) is written
 * in English (has Latin words and no Thai characters), so Thai mode can display a
 * subtle original-language label without machine-translating the source text.
 */
export function isEnglishSourceText(...parts: Array<string | null | undefined>): boolean {
  const joined = parts.filter((p): p is string => Boolean(p && p.trim())).join(" ");
  if (!joined) return false;
  return /[A-Za-z]{3,}/.test(joined) && !/[\u0E00-\u0E7F]/.test(joined);
}
