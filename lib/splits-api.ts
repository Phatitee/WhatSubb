// The shapes the split API returns, shared by the server and the web app.
import type { PromptPayKind } from "./promptpay";
import type { ShareStatus, SplitMode } from "./splits";
import type { BillingCycle } from "./cycles";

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
