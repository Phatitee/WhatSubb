// The split API: the shapes the server returns, and the calls the web app makes.
import type { BillingCycle } from "./cycles";
import type { PromptPayKind } from "./promptpay";
import type { ShareStatus, SplitMode } from "./splits";
import { pickCatalog, type Locale } from "./i18n";
import { receiptsCatalog } from "./i18n/messages/receipts";
import { api, ApiError } from "./tracker-api";

export interface PromptPayProfile {
  kind: PromptPayKind;
  /** Only the last four digits; the full number never leaves the server except inside a QR. */
  masked: string;
  displayName: string;
}

export interface PromptPayView {
  /** false when the server has no encryption key: no number can be saved and no QR made. */
  available: boolean;
  profile: PromptPayProfile | null;
}

export interface SplitMember {
  id: string;
  name: string;
  amountInMinorUnits: number | null;
}

export interface SplitShare {
  id: string;
  memberId: string;
  /** null after the friend was removed. */
  name: string | null;
  amountInMinorUnits: number;
  thbAmountInMinorUnits: number | null;
  status: ShareStatus;
}

export interface SplitCollection {
  id: string;
  dueDate: string;
  currency: "THB" | "USD";
  amountInMinorUnits: number;
  ownerAmountInMinorUnits: number;
  thbAmountInMinorUnits: number | null;
  thbOwnerAmountInMinorUnits: number | null;
  shares: SplitShare[];
}

export interface SplitSettings {
  mode: SplitMode;
  leadDays: number;
  ownerAmountInMinorUnits: number | null;
  members: SplitMember[];
}

export interface SplitView {
  /** null when this bill was never split. Echo it in If-Match to change the split. */
  version: number | null;
  active: boolean;
  settings: SplitSettings | null;
  /** Newest first. The first one is the current period. */
  collections: SplitCollection[];
  next: { dueDate: string; createsOn: string } | null;
  /** The charge that settings are checked against. null when the bill cannot be split now. */
  amountToSplit: number | null;
  /** The bill's price or the friends changed after the current period was created. */
  canUpdateCurrent: boolean;
  /** Custom amounts no longer add up to the bill, so no new period is created until they do. */
  amountsNeedReview: boolean;
  /** Friends already split with on other bills in the same space. */
  suggestions: string[];
  promptPay: PromptPayView;
}

export interface SplitSettingsInput {
  mode: SplitMode;
  leadDays: number;
  ownerAmountInMinorUnits: number | null;
  members: { id?: string; name: string; amountInMinorUnits: number | null }[];
}

export interface ShareQr {
  payload: string;
  amountInMinorUnits: number;
  service: string;
  cycle: BillingCycle;
  dueDate: string;
  displayName: string;
  /** Every friend pays the same this period. */
  everyoneSame: boolean;
}

const splitPath = (billId: string) => `/subscriptions/${billId}/split`;

async function request<T>(path: string, method = "GET", body?: object, version?: number): Promise<T> {
  return (await (await api(path, method, body, version)).json()) as T;
}

export const loadSplitView = (billId: string) => request<SplitView>(splitPath(billId));

export const saveSplit = (billId: string, input: SplitSettingsInput, version: number | null) =>
  request<SplitView>(splitPath(billId), "PUT", input, version ?? undefined);

export const stopSplit = (billId: string, version: number) =>
  request<SplitView>(`${splitPath(billId)}/stop`, "POST", {}, version);

export const updateCurrentPeriod = (billId: string, collectionId: string) =>
  request<SplitView>(`${splitPath(billId)}/collections/${collectionId}/update`, "POST", {});

export const saveThbTotal = (billId: string, collectionId: string, amountInMinorUnits: number) =>
  request<SplitView>(`${splitPath(billId)}/collections/${collectionId}/thb`, "PUT", { amountInMinorUnits });

export const setShareStatus = (billId: string, shareId: string, status: ShareStatus) =>
  request<SplitView>(`${splitPath(billId)}/shares/${shareId}/status`, "POST", { status });

export const loadShareQr = (billId: string, shareId: string) =>
  request<ShareQr>(`${splitPath(billId)}/shares/${shareId}/qr`);

export const loadPromptPay = () => request<PromptPayView>("/promptpay");

export const savePromptPay = (input: { kind: PromptPayKind; id?: string; displayName: string }) =>
  request<PromptPayView>("/promptpay", "PUT", input);

export async function removePromptPay(): Promise<void> {
  await api("/promptpay", "DELETE");
}

const MESSAGES: Record<string, string> = {
  split_changed: "This split was changed somewhere else. The latest version is shown now.",
  member_unavailable: "That friend was removed from the split. The latest version is shown now.",
  share_unavailable: "This period changed. The latest version is shown now.",
  share_settled: "This share is no longer waiting for payment. The latest version is shown now.",
  period_not_current: "A newer period has started. The latest version is shown now.",
  split_stopped: "This split was stopped. The latest version is shown now.",
  split_amounts_mismatch: "The amounts must add up to the bill.",
  split_too_small: "The bill is too small to split between this many people.",
  split_paid_exceeds: "Your friends have already paid more than the new amount. Undo a payment first, or keep this period as it is.",
  split_currency_changed: "The bill’s currency changed after some friends paid. Undo those payments first, or keep this period as it is.",
  split_bill_inactive: "Only an active bill can be split.",
  split_bill_no_date: "Add a billing date to the bill first.",
  split_members_required: "Add at least one friend.",
  split_amount_invalid: "Enter an amount for each friend. Your own amount can be 0.",
  split_lead_invalid: "Choose fewer days than the time between two charges.",
  member_name_invalid: "Use a display name, not a phone number or email.",
  member_name_taken: "Each friend needs a different name.",
  thb_amount_invalid: "Enter the baht amount to collect.",
  thb_amount_needed: "Enter the baht amount to collect first.",
  promptpay_missing: "Add your PromptPay number first.",
  promptpay_off: "PromptPay QR codes aren’t available right now. You can still track who has paid.",
  promptpay_unreadable: "Your saved PromptPay number can’t be used anymore. Enter it again.",
  promptpay_invalid: "Enter a Thai mobile number or a 15-digit e-wallet ID.",
  national_id_not_accepted: "That looks like a national ID number. WhatSubb doesn’t accept or store one. Use your PromptPay phone number or e-wallet ID.",
  display_name_invalid: "Enter the name to show beside the QR. Don’t use a number.",
};

/** These mean the screen is out of date, so the caller loads the split again. */
const STALE = new Set([
  "split_changed", "member_unavailable", "share_unavailable", "share_settled", "period_not_current", "split_stopped",
]);

export function splitError(
  error: unknown,
  fallback: string,
  locale: Locale = "en",
): { message: string; stale: boolean } {
  const code = error instanceof ApiError ? error.code : undefined;
  const localized = pickCatalog(receiptsCatalog, locale).split.errors as Record<string, string>;
  return {
    message: (code && (localized[code] ?? MESSAGES[code])) || fallback,
    stale: Boolean(code && STALE.has(code)),
  };
}
