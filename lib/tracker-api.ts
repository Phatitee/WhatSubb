import {
  isValidStoredBill,
  type Bill,
  type BillCategory,
  type CustomDueDate,
} from "./bills";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super("HTTP " + status);
  }
}

export interface AccountProfile {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  timezone: string;
  remindersEnabled?: boolean;
}

export interface PaymentRecord {
  id: string;
  subscriptionId: string;
  scheduledDueDate: string | null;
  paidOn: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  createdAt: string;
}

export async function api(
  path: string,
  method = "GET",
  body?: object,
  version?: number,
  extraHeaders?: Record<string, string>,
) {
  const response = await fetch("/api/v1" + path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      ...(body && { "Content-Type": "application/json" }),
      ...(version !== undefined && { "If-Match": '"' + version + '"' }),
      ...extraHeaders,
    },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) {
    let code: string | undefined;
    try {
      const payload = (await response.json()) as { error?: unknown };
      if (typeof payload.error === "string") code = payload.error;
    } catch {
      // ignore non-JSON error responses
    }
    throw new ApiError(response.status, code);
  }
  return response;
}

export type ApiSubscriptionRow = {
  id: string;
  name: string;
  amountInMinorUnits: number;
  currency: Bill["currency"];
  cycle: Bill["cycle"];
  category?: BillCategory;
  logo?: string | null;
  remindersEnabled?: boolean;
  reminderOffsets?: number[];
  nextBillingDate?: string | null;
  nextBillingDateSource?: string | null;
  billingAnchorDay?: number | null;
  trialEndDate?: string | null;
  cycleInterval?: number | null;
  installmentsTotal?: number | null;
  installmentsPaid?: number | null;
  variableRecentAmounts?: number[] | null;
  customDates?: CustomDueDate[] | null;
  version?: number;
};

export type TrackerBill = Bill & {
  version?: number;
  nextBillingDateSource?: string | null;
};

export function accountBill(row: ApiSubscriptionRow): TrackerBill {
  const item: TrackerBill = {
    id: row.id,
    name: row.name,
    amountInMinorUnits: row.amountInMinorUnits,
    currency: row.currency,
    cycle: row.cycle,
    nextBillingDate: row.nextBillingDate ?? "",
    ...(row.category !== undefined ? { category: row.category } : {}),
    ...(row.logo !== undefined ? { logo: row.logo } : {}),
    ...(row.remindersEnabled !== undefined
      ? { remindersEnabled: row.remindersEnabled }
      : {}),
    ...(row.reminderOffsets !== undefined
      ? { reminderOffsets: row.reminderOffsets }
      : {}),
    ...(row.billingAnchorDay != null ? { billingAnchorDay: row.billingAnchorDay } : {}),
    ...(row.trialEndDate ? { trialEndDate: row.trialEndDate } : {}),
    ...(row.cycleInterval != null ? { cycleInterval: row.cycleInterval } : {}),
    ...(row.installmentsTotal != null
      ? { installmentsTotal: row.installmentsTotal }
      : {}),
    ...(row.installmentsPaid != null
      ? { installmentsPaid: row.installmentsPaid }
      : {}),
    ...(row.variableRecentAmounts?.length
      ? { variableRecentAmounts: row.variableRecentAmounts }
      : {}),
    ...(row.customDates?.length ? { customDates: row.customDates } : {}),
    ...(row.nextBillingDateSource !== undefined
      ? { nextBillingDateSource: row.nextBillingDateSource }
      : {}),
    version: row.version,
  };
  if (
    !isValidStoredBill(item) ||
    !Number.isSafeInteger(row.version) ||
    Number(row.version) < 1
  )
    throw Error("Invalid subscription");
  return item;
}
