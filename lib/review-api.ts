// Client for the review queue, notifications, Gmail sync and ignore rules.
import type { ConfirmationErrors, DiscoveryCycle, DismissReason } from "./discovery";
import { ApiError } from "./tracker-api";
import type { VehicleRenewalType } from "./vehicles";

export type CandidateState = "pending" | "approved" | "linked" | "dismissed";

export interface CandidateMatch {
  subscriptionId: string;
  name: string;
  status: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  cycle: string;
  cycleInterval: number | null;
  billingAccount: string | null;
  nextBillingDate: string | null;
  reason: string | null;
}

export interface CandidateEvidence {
  id: string;
  sourceKind: "ocr" | "gmail";
  label: string;
  documentId: string | null;
  emailMessageId: string | null;
  occurredOn: string | null;
  amountInMinorUnits: number | null;
  currency: "THB" | "USD" | null;
  invoiceRef: string | null;
  status: string;
  countedAsPaymentOf: string | null;
  fieldsMeta: Record<string, { confidence?: number; evidence?: string | null; uncertain?: boolean }> | null;
}

export interface ReviewCandidate {
  id: string;
  kind: "new" | "price_change";
  state: CandidateState;
  serviceName: string | null;
  initials: string;
  billingAccount: string | null;
  sources: { ocr: number; gmail: number };
  evidenceCount: number;
  periodCount: number;
  amountInMinorUnits: number | null;
  previousAmountInMinorUnits: number | null;
  currency: "THB" | "USD" | null;
  cycle: DiscoveryCycle | null;
  cycleInterval: number | null;
  cycleSource: "extracted" | "inferred" | null;
  latestPaidOn: string | null;
  renewalDate: string | null;
  renewalDateSource: "extracted" | "estimated" | null;
  trialEndDate: string | null;
  missingFields: string[];
  /** Empty when the card can be confirmed together with others as it stands. */
  bulkBlockers: string[];
  match: CandidateMatch | null;
  decision: string | null;
  dismissReason: string | null;
  targetSubscriptionId: string | null;
  decidedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  evidence?: CandidateEvidence[];
}

export interface ReviewSummary {
  pendingCount: number;
  unreadNotifications: number;
  unconfirmedMonthlyEstimates: { currency: "THB" | "USD"; amountInMinorUnits: number }[];
  processing: { ocrRunning: number; ocrFailed: number; emailSyncRunning: number; emailSyncFailed: number };
}

export interface DecisionResponse {
  candidate: ReviewCandidate;
  alreadyResolved: boolean;
  subscriptionId: string | null;
}

export interface NotificationItem {
  id: string;
  kind:
    | "upcoming_charge" | "trial_ending" | "price_change" | "monthly_summary" | "sync_summary"
    | "split_ready" | "split_unpaid" | "split_amounts";
  title: string;
  body: string | null;
  subscriptionId: string | null;
  candidateId: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface IgnoreRule {
  id: string;
  serviceLabel: string;
  accountLabel: string | null;
  status: "active" | "revoked";
  createdAt: string;
  revokedAt: string | null;
}

export interface EmailSyncJob {
  id: string;
  mode: "initial" | "extend" | "incremental";
  rangeDays: number;
  state: "queued" | "running" | "succeeded" | "failed";
  messagesScanned: number;
  candidatesCreated: number;
  paymentsMatched: number;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface EmailAccount {
  id: string;
  provider: "gmail";
  address: string;
  status: "connected" | "revoked" | "disconnected";
  statusReason: string | null;
  syncedRangeDays: number;
  lastSyncedAt: string | null;
  connectedAt: string;
  latestJob: EmailSyncJob | null;
}

export interface PossibleDuplicate {
  subscriptionId: string;
  name: string;
  status: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  cycle: string;
  billingAccount: string | null;
}

/** Error with the server's field errors and duplicate matches, so the form can keep input. */
export class ReviewApiError extends ApiError {
  fieldErrors: ConfirmationErrors = {};
  matches: PossibleDuplicate[] = [];
  /** Where the bill is now, when linking would move it (bill_would_move). */
  currentPlace?: string;
}

async function request<T>(path: string, method = "GET", body?: object): Promise<T> {
  const response = await fetch("/api/v1" + path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    let payload: { error?: unknown; message?: unknown; errors?: unknown; matches?: unknown; currentPlace?: unknown } = {};
    try {
      payload = await response.json();
    } catch {
      // Non-JSON error body.
    }
    const error = new ReviewApiError(response.status, typeof payload.error === "string" ? payload.error : undefined);
    if (typeof payload.message === "string") error.message = payload.message;
    if (payload.errors && typeof payload.errors === "object") error.fieldErrors = payload.errors as ConfirmationErrors;
    if (typeof payload.currentPlace === "string") error.currentPlace = payload.currentPlace;
    if (Array.isArray(payload.matches)) error.matches = payload.matches as PossibleDuplicate[];
    throw error;
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export type BulkConfirmResult =
  | { id: string; outcome: "approved"; subscriptionId: string; name: string }
  | { id: string; outcome: "already_resolved"; state: CandidateState }
  | { id: string; outcome: "skipped"; reason: string };

export const BULK_SKIP_LABELS: Record<string, string> = {
  changed: "it changed after you selected it",
  possible_duplicate: "it may match a subscription you already track",
  missing_fields: "some details are missing",
  needs_check: "a scanned value needs checking",
  inferred_cycle: "the billing cycle is a guess",
  matches_existing: "it may belong to a subscription you track",
  price_change: "it is a price change",
  not_found: "it is no longer available",
};

/** A response that is not the expected shape is treated like a failed request, never shown as data. */
async function expectShape<T>(promise: Promise<T>, ok: (value: T) => boolean): Promise<T> {
  const value = await promise;
  if (!ok(value)) throw new ReviewApiError(502, "unexpected_response");
  return value;
}

function isSummary(value: ReviewSummary): boolean {
  return Boolean(value) && typeof value.pendingCount === "number" && typeof value.unreadNotifications === "number"
    && Array.isArray(value.unconfirmedMonthlyEstimates) && typeof value.processing === "object" && value.processing !== null;
}

export const reviewApi = {
  summary: () => expectShape(request<ReviewSummary>("/review/summary"), isSummary),
  list: (state: CandidateState = "pending") =>
    expectShape(request<ReviewCandidate[]>(`/review/candidates?state=${state}`), Array.isArray),
  get: (id: string) => request<ReviewCandidate>(`/review/candidates/${encodeURIComponent(id)}`),
  confirm: (id: string, fields: Record<string, unknown>, allowDuplicate = false) =>
    request<DecisionResponse>(`/review/candidates/${encodeURIComponent(id)}/confirm`, "POST", { fields, allowDuplicate }),
  bulkConfirm: (items: { id: string; version: number }[]) =>
    request<{ results: BulkConfirmResult[] }>("/review/candidates/bulk-confirm", "POST", { items }),
  acceptPrice: (id: string) => request<DecisionResponse>(`/review/candidates/${encodeURIComponent(id)}/confirm`, "POST", {}),
  link: (
    id: string,
    subscriptionId: string,
    vehicle?: { vehicleId: string; vehicleRenewalType: VehicleRenewalType; moveBill?: boolean },
  ) =>
    request<DecisionResponse>(`/review/candidates/${encodeURIComponent(id)}/link`, "POST", {
      subscriptionId,
      ...vehicle,
    }),
  dismiss: (id: string, reason: DismissReason) =>
    request<DecisionResponse>(`/review/candidates/${encodeURIComponent(id)}/dismiss`, "POST", { reason }),
  duplicates: (input: { name: string; currency: "THB" | "USD"; billingAccount?: string; excludeSubscriptionId?: string; vehicleId?: string }) =>
    request<{ subscriptions: PossibleDuplicate[]; candidates: ReviewCandidate[] }>("/review/duplicates", "POST", input),
  notifications: () => expectShape(request<NotificationItem[]>("/notifications"), Array.isArray),
  markRead: (id: string) => request<void>(`/notifications/${encodeURIComponent(id)}/read`, "POST", {}),
  markAllRead: () => request<{ marked: number }>("/notifications/read-all", "POST", {}),
  ignoreRules: () => expectShape(request<IgnoreRule[]>("/ignore-rules"), Array.isArray),
  revokeRule: (id: string) => request<void>(`/ignore-rules/${encodeURIComponent(id)}/revoke`, "POST", {}),
  emailAccounts: () =>
    expectShape(request<{ gmailAvailable: boolean; gmailTesting?: boolean; accounts: EmailAccount[] }>("/email-accounts"), (v) => Boolean(v) && Array.isArray(v.accounts)),
  connectGmail: async (rangeDays: 90 | 365, fromAdd = false) => {
    // During rollout, never follow an authorization URL whose callback would start a search.
    const result = await request<{ authorizationUrl: string; manualSearch?: boolean }>(
      "/email-accounts/gmail/connect", "POST", { rangeDays, fromAdd },
    ).catch((error) => {
      if (error instanceof ReviewApiError && error.status === 400) throw new ReviewApiError(400, "manual_search_unavailable");
      throw error;
    });
    if (!result.manualSearch) throw new ReviewApiError(503, "manual_search_unavailable");
    return result;
  },
  sync: (id: string, rangeDays?: 90 | 365) =>
    request<EmailSyncJob>(`/email-accounts/${encodeURIComponent(id)}/sync`, "POST", rangeDays ? { rangeDays } : {}),
  disconnect: (id: string) => request<void>(`/email-accounts/${encodeURIComponent(id)}`, "DELETE"),
};

/** Fired after any review decision or bill change so the badge, banner and totals refresh together. */
export const REVIEW_CHANGED_EVENT = "whatsubb:review-changed";
export const BILLS_CHANGED_EVENT = "whatsubb:bills-changed";

export function announceReviewChange(options: { billsChanged?: boolean } = {}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(REVIEW_CHANGED_EVENT));
  if (options.billsChanged) window.dispatchEvent(new CustomEvent(BILLS_CHANGED_EVENT));
}

export const DISMISS_LABELS: Record<DismissReason, { title: string; detail: string }> = {
  evidence: { title: "Ignore this evidence only", detail: "Future bills from this service can still appear for review." },
  one_time: { title: "It was a one-time purchase", detail: "This payment is not treated as a subscription." },
  stop_service: { title: "Stop suggesting this service for this account", detail: "You can turn this back on under Account › Email sync." },
};

export function gmailMessageUrl(messageId: string): string {
  return `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(messageId)}`;
}
