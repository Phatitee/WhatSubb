// Shared rules for subscription discovery: evidence keys, grouping, cycle inference,
// renewal estimates and the confirmation checks that both the review UI and the API run.
import { addDaysIso, addMonthsClamped, isValidIsoDate } from "./cycles";
import { isValidMinorAmount } from "./bills";
import type { Locale } from "./i18n";
import { isUuid, isVehicleRenewalType, type VehicleRenewalType } from "./vehicles";

export const DISCOVERY_CYCLES = [
  "monthly",
  "annual",
  "weekly",
  "every_n_months",
  "every_n_years",
] as const;
export type DiscoveryCycle = (typeof DISCOVERY_CYCLES)[number];

export const CANDIDATE_STATES = ["pending", "approved", "linked", "dismissed"] as const;
export type CandidateState = (typeof CANDIDATE_STATES)[number];

export const DISMISS_REASONS = ["evidence", "one_time", "stop_service"] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

export const SUBSCRIPTION_STATUSES = ["active", "paused", "cancelled", "expired"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const EVENT_KINDS = [
  "payment",
  "promotion",
  "failed_charge",
  "refund",
  "cancellation",
  "unknown",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export type Currency = "THB" | "USD";

export function isDiscoveryCycle(value: unknown): value is DiscoveryCycle {
  return typeof value === "string" && (DISCOVERY_CYCLES as readonly string[]).includes(value);
}

export function isDismissReason(value: unknown): value is DismissReason {
  return typeof value === "string" && (DISMISS_REASONS as readonly string[]).includes(value);
}

export function isSubscriptionStatus(value: unknown): value is SubscriptionStatus {
  return typeof value === "string" && (SUBSCRIPTION_STATUSES as readonly string[]).includes(value);
}

const CORPORATE_SUFFIXES = new Set([
  "inc", "incorporated", "ltd", "limited", "llc", "co", "corp", "corporation", "company",
  "plc", "pte", "gmbh", "sa", "bv", "thailand", "th", "pcl", "public",
  "จำกัด", "บริษัท", "มหาชน",
]);

const TLDS = /\.(com|net|org|io|co|tv|app|ai|me|th|co\.th|in\.th)(\b|$)/g;

/**
 * Normalized merchant identity used for matching. "NETFLIX.COM" and "Netflix, Inc." both
 * become "netflix". Plans are not stripped, so "Spotify Family" stays different from "Spotify".
 */
export function normalizeMerchantKey(raw: string | null | undefined): string {
  if (!raw) return "unknown";
  const lowered = raw.normalize("NFKC").toLowerCase().replace(TLDS, " ");
  const tokens = lowered
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token && !CORPORATE_SUFFIXES.has(token));
  const key = tokens.join("").slice(0, 120);
  return key || "unknown";
}

/** Billing account text normalized before the server hashes it into a matching key. */
export function normalizeAccountKey(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 160);
}

/** Masked account label safe to show and store: "p***@example.test", "•••• 4242". */
export function maskAccount(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim();
  if (!value) return null;
  const at = value.indexOf("@");
  if (at > 0) {
    const local = value.slice(0, at);
    const domain = value.slice(at + 1);
    return `${local[0]}***@${domain}`.slice(0, 120);
  }
  const digits = value.replace(/\D/g, "");
  if (digits.length >= 4) return `•••• ${digits.slice(-4)}`;
  if (value.length <= 2) return `${value[0]}***`;
  return `${value.slice(0, 2)}***`;
}

export function candidateGroupKey(input: {
  merchantKey: string;
  accountKey: string;
  currency: Currency | null;
}): string {
  return [input.merchantKey, input.accountKey, input.currency ?? "-"].join("|").slice(0, 400);
}

function normalizeInvoiceRef(raw: string): string {
  return raw.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Key for one actual charge. An invoice or transaction id identifies the charge across
 * sources (a scanned receipt and the same receipt in Gmail). Without one, the merchant,
 * billing account, amount and payment date must all agree.
 */
export function paymentEvidenceKey(input: {
  merchantKey: string;
  accountKey: string;
  invoiceRef: string | null;
  paidOn: string | null;
  amountInMinorUnits: number | null;
  currency: Currency | null;
}): string | null {
  if (input.invoiceRef && normalizeInvoiceRef(input.invoiceRef)) {
    return `inv:${input.merchantKey}|${normalizeInvoiceRef(input.invoiceRef)}`.slice(0, 400);
  }
  if (!input.paidOn || input.amountInMinorUnits === null || !input.currency) return null;
  return [
    "day",
    input.merchantKey,
    input.accountKey,
    input.currency,
    String(input.amountInMinorUnits),
    input.paidOn,
  ].join("|").slice(0, 400);
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000);
}

/**
 * Infers a billing cycle from the gaps between payment dates. Returns null when the
 * dates do not show a clear pattern. An inferred cycle is a suggestion, never a fact.
 */
export function inferCycleFromDates(
  paidDates: readonly string[],
): { cycle: DiscoveryCycle; cycleInterval: number | null } | null {
  const dates = [...new Set(paidDates.filter((d) => isValidIsoDate(d)))].sort();
  if (dates.length < 2) return null;
  const gaps: number[] = [];
  for (let i = 1; i < dates.length; i += 1) gaps.push(daysBetween(dates[i - 1], dates[i]));
  const sorted = [...gaps].sort((x, y) => x - y);
  const median = sorted[Math.floor(sorted.length / 2)];
  if (median >= 6 && median <= 8) return { cycle: "weekly", cycleInterval: null };
  if (median >= 27 && median <= 33) return { cycle: "monthly", cycleInterval: null };
  if (median >= 85 && median <= 95) return { cycle: "every_n_months", cycleInterval: 3 };
  if (median >= 175 && median <= 190) return { cycle: "every_n_months", cycleInterval: 6 };
  if (median >= 355 && median <= 375) return { cycle: "annual", cycleInterval: null };
  return null;
}

export interface RecurringPatternPayment {
  paidOn: string | null;
  amountInMinorUnits: number | null;
  currency: Currency | null;
}

const PATTERN_WINDOWS: readonly {
  cycle: DiscoveryCycle;
  cycleInterval: number | null;
  minDays: number;
  maxDays: number;
  minPayments: number;
}[] = [
  { cycle: "weekly", cycleInterval: null, minDays: 6, maxDays: 8, minPayments: 3 },
  { cycle: "monthly", cycleInterval: null, minDays: 27, maxDays: 33, minPayments: 2 },
  { cycle: "every_n_months", cycleInterval: 3, minDays: 85, maxDays: 95, minPayments: 2 },
  { cycle: "every_n_months", cycleInterval: 6, minDays: 175, maxDays: 190, minPayments: 2 },
  { cycle: "annual", cycleInterval: null, minDays: 355, maxDays: 375, minPayments: 2 },
];

/**
 * Checks whether a merchant's payments (each already deduplicated to one charge) form a true
 * repeating billing pattern: regular intervals matching one cycle AND the same or nearly the
 * same amount. Irregular one-off purchases (such as ride receipts or grocery runs) return null.
 */
export function detectRecurringPattern(
  payments: readonly RecurringPatternPayment[],
): { cycle: DiscoveryCycle; cycleInterval: number | null } | null {
  const valid = payments
    .filter(
      (p): p is { paidOn: string; amountInMinorUnits: number; currency: Currency } =>
        Boolean(p.paidOn && isValidIsoDate(p.paidOn)) &&
        typeof p.amountInMinorUnits === "number" &&
        Number.isSafeInteger(p.amountInMinorUnits) &&
        p.amountInMinorUnits > 0 &&
        (p.currency === "THB" || p.currency === "USD"),
    )
    .sort((a, b) => a.paidOn.localeCompare(b.paidOn));
  if (valid.length < 2) return null;

  const currency = valid[0].currency;
  if (valid.some((p) => p.currency !== currency)) return null;

  const gaps: number[] = [];
  for (let i = 1; i < valid.length; i += 1) {
    gaps.push(daysBetween(valid[i - 1].paidOn, valid[i].paidOn));
  }
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  // Every gap must be at least one billing period, so the shortest gap identifies the base cycle.
  const baseGap = sortedGaps[0];
  const window = PATTERN_WINDOWS.find((w) => baseGap >= w.minDays && baseGap <= w.maxDays);
  if (!window || valid.length < window.minPayments) return null;

  let oneX = 0;
  let twoX = 0;
  for (const gap of gaps) {
    if (gap >= window.minDays && gap <= window.maxDays) {
      oneX += 1;
    } else if (gaps.length >= 2 && gap >= window.minDays * 2 && gap <= window.maxDays * 2) {
      twoX += 1;
    } else {
      return null;
    }
  }
  if (oneX === 0 || twoX > 1 || oneX < Math.ceil(gaps.length / 2)) return null;

  const amounts = valid.map((p) => p.amountInMinorUnits).sort((a, b) => a - b);
  const minAmt = amounts[0];
  const maxAmt = amounts[amounts.length - 1];
  const medianAmt = amounts[Math.floor(amounts.length / 2)];
  const maxSpread = valid.length === 2 ? 0.05 : 0.1;
  const baseline = valid.length === 2 ? minAmt : medianAmt;
  if ((maxAmt - minAmt) / baseline > maxSpread) return null;

  return { cycle: window.cycle, cycleInterval: window.cycleInterval };
}

/** Next renewal after the latest payment, keeping the payment's day of month. */
export function estimateRenewalDate(
  latestPaidOn: string | null,
  cycle: DiscoveryCycle | null,
  cycleInterval: number | null,
  today?: string,
): string | null {
  if (!latestPaidOn || !cycle || !isValidIsoDate(latestPaidOn)) return null;
  const anchorDay = Number(latestPaidOn.slice(8, 10));
  const step = (from: string, n: number): string => {
    switch (cycle) {
      case "weekly":
        return addDaysIso(latestPaidOn, 7 * n);
      case "monthly":
        return addMonthsClamped(latestPaidOn, n, anchorDay);
      case "annual":
        return addMonthsClamped(latestPaidOn, 12 * n, anchorDay);
      case "every_n_months":
        return addMonthsClamped(latestPaidOn, (cycleInterval ?? 1) * n, anchorDay);
      case "every_n_years":
        return addMonthsClamped(latestPaidOn, 12 * (cycleInterval ?? 1) * n, anchorDay);
    }
    return from;
  };
  let n = 1;
  let next = step(latestPaidOn, n);
  // Roll forward to the first renewal on or after today, so an old receipt never yields a
  // renewal date in the past.
  while (today && next < today && n < 2000) {
    n += 1;
    next = step(latestPaidOn, n);
  }
  return next;
}

export interface ConfirmationFields {
  name: string;
  amountInMinorUnits: number;
  currency: Currency;
  cycle: DiscoveryCycle;
  cycleInterval: number | null;
  renewalDate: string | null;
  renewalDateUnknown: boolean;
  billingAccount: string | null;
  /** Optional vehicle the user chose for this bill. Ownership is checked by the API. */
  vehicleId: string | null;
  vehicleRenewalType: VehicleRenewalType | null;
}

export type ConfirmationErrors = Partial<
  Record<"name" | "amountInMinorUnits" | "currency" | "cycle" | "cycleInterval" | "renewalDate" | "billingAccount" | "vehicleId" | "vehicleRenewalType", string>
>;

/**
 * The checks every confirmation passes, in the review card and again on the server.
 * A service name, price, currency and usable billing cycle are required. The renewal date
 * is either a valid date or explicitly marked unknown.
 */
export function validateConfirmationFields(
  raw: Record<string, unknown>,
): { ok: true; value: ConfirmationFields } | { ok: false; errors: ConfirmationErrors } {
  const errors: ConfirmationErrors = {};
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name || name.length > 120 || name.includes("\0")) errors.name = "Enter the service name.";
  const amount = raw.amountInMinorUnits;
  if (!isValidMinorAmount(amount)) errors.amountInMinorUnits = "Enter the price.";
  const currency = raw.currency;
  if (currency !== "THB" && currency !== "USD") errors.currency = "Choose THB or USD.";
  const cycle = raw.cycle;
  if (!isDiscoveryCycle(cycle)) errors.cycle = "Choose how often it renews.";
  let cycleInterval: number | null = null;
  if (cycle === "every_n_months" || cycle === "every_n_years") {
    const interval = raw.cycleInterval;
    if (typeof interval !== "number" || !Number.isSafeInteger(interval) || interval < 2 || interval > 120) {
      errors.cycleInterval = "Enter how many months or years between renewals.";
    } else {
      cycleInterval = interval;
    }
  }
  const renewalDateUnknown = raw.renewalDateUnknown === true;
  let renewalDate: string | null = null;
  if (!renewalDateUnknown) {
    const value = raw.renewalDate;
    if (typeof value !== "string" || !isValidIsoDate(value) || value.startsWith("0000")) {
      errors.renewalDate = "Enter the renewal date or mark it unknown.";
    } else {
      renewalDate = value;
    }
  }
  let billingAccount: string | null = null;
  if (raw.billingAccount !== undefined && raw.billingAccount !== null && raw.billingAccount !== "") {
    if (typeof raw.billingAccount !== "string" || raw.billingAccount.trim().length > 120) {
      errors.billingAccount = "Use 120 characters or fewer.";
    } else {
      billingAccount = raw.billingAccount.trim() || null;
    }
  }
  let vehicleId: string | null = null;
  if (raw.vehicleId !== undefined && raw.vehicleId !== null && raw.vehicleId !== "") {
    if (!isUuid(raw.vehicleId)) errors.vehicleId = "Choose one of your vehicles.";
    else vehicleId = raw.vehicleId;
  }
  let vehicleRenewalType: VehicleRenewalType | null = null;
  if (raw.vehicleRenewalType !== undefined && raw.vehicleRenewalType !== null && raw.vehicleRenewalType !== "") {
    if (!isVehicleRenewalType(raw.vehicleRenewalType)) errors.vehicleRenewalType = "Choose a renewal type.";
    else if (raw.vehicleId === undefined || raw.vehicleId === null || raw.vehicleId === "")
      errors.vehicleRenewalType = "Choose a vehicle for this renewal.";
    else vehicleRenewalType = raw.vehicleRenewalType;
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      vehicleId,
      vehicleRenewalType,
      name,
      amountInMinorUnits: amount as number,
      currency: currency as Currency,
      cycle: cycle as DiscoveryCycle,
      cycleInterval,
      renewalDate,
      renewalDateUnknown,
      billingAccount,
    },
  };
}

export interface ExtractedCandidateFields {
  name: string | null;
  amountInMinorUnits: number | null;
  currency: Currency | null;
  cycle: DiscoveryCycle | null;
  renewalDate: string | null;
}

/** Fields the user still has to supply before the candidate can be confirmed. */
export function missingCandidateFields(
  fields: ExtractedCandidateFields,
): ("name" | "amountInMinorUnits" | "currency" | "cycle" | "renewalDate")[] {
  const missing: ("name" | "amountInMinorUnits" | "currency" | "cycle" | "renewalDate")[] = [];
  if (!fields.name) missing.push("name");
  if (fields.amountInMinorUnits === null) missing.push("amountInMinorUnits");
  if (!fields.currency) missing.push("currency");
  if (!fields.cycle) missing.push("cycle");
  if (!fields.renewalDate) missing.push("renewalDate");
  return missing;
}

export interface MatchableSubscription {
  id: string;
  name: string;
  status: SubscriptionStatus;
  amountInMinorUnits: number;
  currency: Currency;
  cycle: string;
  /** Hidden matching key of the billing account, or "" when unknown. */
  accountKey: string;
}

export interface EvidenceForMatch {
  merchantKey: string;
  accountKey: string;
  amountInMinorUnits: number | null;
  currency: Currency | null;
  cycle: DiscoveryCycle | null;
}

export type MatchOutcome =
  | { type: "none" }
  | { type: "renewal"; subscriptionId: string }
  | { type: "price_change"; subscriptionId: string; previousAmountInMinorUnits: number }
  | { type: "ambiguous"; subscriptionId: string; reason: string };

/**
 * Matches one payment against the owner's confirmed subscriptions. A renewal or price
 * change is only automatic when the merchant, the billing account and the currency all
 * agree with exactly one ACTIVE subscription. Anything weaker is left for review.
 */
const MATCH_STATUS_TH: Record<string, string> = {
  paused: "พักไว้",
  cancelled: "ยกเลิกแล้ว",
  expired: "หมดอายุ",
};

export function matchEvidenceToSubscriptions(
  evidence: EvidenceForMatch,
  subscriptions: readonly MatchableSubscription[],
  locale: Locale = "en",
): MatchOutcome {
  const sameMerchant = subscriptions.filter(
    (sub) => normalizeMerchantKey(sub.name) === evidence.merchantKey && evidence.merchantKey !== "unknown",
  );
  if (!sameMerchant.length) return { type: "none" };

  const strong = sameMerchant.filter(
    (sub) =>
      sub.status === "active" &&
      evidence.accountKey !== "" &&
      sub.accountKey === evidence.accountKey &&
      evidence.currency === sub.currency &&
      (evidence.cycle === null || evidence.cycle === sub.cycle),
  );
  if (strong.length === 1 && evidence.amountInMinorUnits !== null) {
    const sub = strong[0];
    if (sub.amountInMinorUnits === evidence.amountInMinorUnits) {
      return { type: "renewal", subscriptionId: sub.id };
    }
    return {
      type: "price_change",
      subscriptionId: sub.id,
      previousAmountInMinorUnits: sub.amountInMinorUnits,
    };
  }

  const sameAccountOrUnknown = sameMerchant.filter((sub) => {
    return !sub.accountKey || !evidence.accountKey || sub.accountKey === evidence.accountKey;
  });
  if (!sameAccountOrUnknown.length) return { type: "none" };
  const best =
    sameAccountOrUnknown.find((sub) => sub.status === "active") ?? sameAccountOrUnknown[0];
  if (locale === "th") {
    const reasons: string[] = ["ชื่อบริการตรงกัน"];
    if (evidence.currency === best.currency) reasons.push("สกุลเงินตรงกัน");
    if (evidence.amountInMinorUnits === best.amountInMinorUnits) reasons.push("ราคาตรงกัน");
    if (!evidence.accountKey || !best.accountKey) {
      reasons.push("ไม่สามารถเทียบชื่อบัญชีผู้ใช้ได้");
    }
    if (best.status !== "active") {
      reasons.push(`บิลเดิมอยู่ในสถานะ${MATCH_STATUS_TH[best.status] ?? best.status} จึงคงสถานะเดิมไว้`);
    }
    return { type: "ambiguous", subscriptionId: best.id, reason: reasons.join(" · ") };
  }
  const reasons: string[] = ["Same service name"];
  if (evidence.currency === best.currency) reasons.push("same currency");
  if (evidence.amountInMinorUnits === best.amountInMinorUnits) reasons.push("same price");
  if (!evidence.accountKey || !best.accountKey) {
    reasons.push("the billing account could not be compared");
  }
  if (best.status !== "active") {
    reasons.push(`the existing subscription is ${best.status}, so it stays as it is`);
  }
  return { type: "ambiguous", subscriptionId: best.id, reason: reasons.join(", ") + "." };
}

/**
 * Next renewal after recording a payment. Older receipts never move the date backward:
 * only a payment on or after the current renewal date advances it.
 */
export function renewalAfterPayment(
  currentRenewal: string | null,
  paidOn: string,
  advance: (from: string) => string | null,
): string | null {
  if (!currentRenewal) return null;
  if (paidOn < currentRenewal) return currentRenewal;
  let next: string | null = currentRenewal;
  let guard = 0;
  while (next && next <= paidOn && guard < 2000) {
    next = advance(next);
    guard += 1;
  }
  return next ?? currentRenewal;
}
