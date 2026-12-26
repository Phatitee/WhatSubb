import {
  isValidStoredBill,
  type Bill,
  type BillCategory,
  type CustomDueDate,
} from "./bills";
import { isLocale, type Locale } from "./i18n";
import type { VehicleRenewalType } from "./vehicles";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly detail?: string,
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
  locale?: Locale | null;
}

export interface PaymentRecord {
  id: string;
  subscriptionId: string;
  scheduledDueDate: string | null;
  paidOn: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  createdAt: string;
  /** Receipts and emails that prove this payment; one payment however many sources. */
  evidence?: { ocr: number; gmail: number };
}

type PrefetchedMeResult =
  | { ok: boolean; status: number; data: unknown }
  | { error: unknown };

type BootstrapWindow = Window & {
  __wsMeInit?: Promise<PrefetchedMeResult>;
  __wsMeReady?: PrefetchedMeResult | null;
};

export function normalizeAccountProfile(
  me: Partial<AccountProfile> | null | undefined,
): AccountProfile | null {
  if (!me || !me.id || !me.email) return null;
  return {
    id: me.id,
    email: me.email,
    name: me.name || me.email.split("@")[0],
    emailVerified: Boolean(me.emailVerified),
    timezone: me.timezone || "Asia/Bangkok",
    remindersEnabled: me.remindersEnabled ?? true,
    locale: isLocale(me.locale) ? me.locale : null,
  };
}

/**
 * Synchronously consumes an already-resolved 200 OK `/api/v1/me` response from the
 * early HTML bootstrap script (only when the server already verified the session
 * during document load). Returns null on error, 401, or when still in-flight so
 * the normal async `api("/me")` path handles redirects and retries cleanly.
 */
export function consumeReadyMeSync(): AccountProfile | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as BootstrapWindow;
  const ready = win.__wsMeReady;
  if (!ready || "error" in ready || !ready.ok) return null;
  const profile = normalizeAccountProfile(ready.data as Partial<AccountProfile>);
  if (!profile) return null;
  delete win.__wsMeReady;
  delete win.__wsMeInit;
  return profile;
}

function consumePrefetchedMe(): Promise<PrefetchedMeResult> | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as BootstrapWindow;
  const pending = win.__wsMeInit ?? null;
  if (pending) {
    delete win.__wsMeInit;
    delete win.__wsMeReady;
  }
  return pending;
}

function activeClientLocale(): Locale | null {
  if (typeof document === "undefined") return null;
  const lang = document.documentElement?.lang;
  return isLocale(lang) ? lang : null;
}

export async function api(
  path: string,
  method = "GET",
  body?: object,
  version?: number,
  extraHeaders?: Record<string, string>,
) {
  let response: Response;
  const clientLocale = activeClientLocale();
  if (path === "/me" && method === "GET" && !body && version === undefined && !extraHeaders) {
    const prefetched = consumePrefetchedMe();
    if (prefetched) {
      const settled = await prefetched;
      if ("error" in settled) throw settled.error;
      if (!settled.ok) {
        const payload = settled.data as { error?: unknown; message?: unknown } | null;
        const code = typeof payload?.error === "string" ? payload.error : undefined;
        const detail = typeof payload?.message === "string" ? payload.message : undefined;
        throw new ApiError(settled.status, code, detail);
      }
      return new Response(JSON.stringify(settled.data), {
        status: settled.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    response = await fetch("/api/v1" + path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      ...(clientLocale ? { headers: { "X-WhatSubb-Locale": clientLocale } } : {}),
    });
  } else {
    response = await fetch("/api/v1" + path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        ...(body && { "Content-Type": "application/json" }),
        ...(version !== undefined && { "If-Match": '"' + version + '"' }),
        ...(clientLocale && { "X-WhatSubb-Locale": clientLocale }),
        ...extraHeaders,
      },
      body: body && JSON.stringify(body),
    });
  }
  if (!response.ok) {
    let code: string | undefined;
    let detail: string | undefined;
    try {
      const payload = (await response.json()) as { error?: unknown; message?: unknown };
      if (typeof payload.error === "string") code = payload.error;
      if (typeof payload.message === "string") detail = payload.message;
    } catch {
      // ignore non-JSON error responses
    }
    throw new ApiError(response.status, code, detail);
  }
  return response;
}

/**
 * Posts to an auth endpoint that accepts an optional `locale` field.
 * During deploy windows where the web frontend ships before the API, an older
 * API rejects the unknown `locale` key with a bare HTTP 400 (`message: "Bad Request"`).
 * Retries once without `locale` while never retrying explicit field validation errors.
 */
export async function postAuthWithLocaleFallback<T extends Record<string, unknown>>(
  path: "/auth/signup" | "/auth/resend-verification" | "/auth/forgot-password",
  body: T,
  locale: Locale,
  requestFn: typeof api = api,
): Promise<Response> {
  try {
    return await requestFn(path, "POST", { ...body, locale });
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.status === 400 &&
      (!err.detail || err.detail === "Bad Request")
    ) {
      return requestFn(path, "POST", body);
    }
    throw err;
  }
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
  status?: "active" | "paused" | "cancelled" | "expired";
  billingAccount?: string | null;
  vehicleId?: string | null;
  vehicleRenewalType?: VehicleRenewalType | null;
  space?: string | null;
  paymentMethodId?: string | null;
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
    ...(row.status ? { status: row.status } : {}),
    ...(row.billingAccount ? { billingAccount: row.billingAccount } : {}),
    ...(row.vehicleId ? { vehicleId: row.vehicleId } : {}),
    ...(row.vehicleId && row.vehicleRenewalType
      ? { vehicleRenewalType: row.vehicleRenewalType }
      : {}),
    ...(row.space ? { space: row.space } : {}),
    ...(row.paymentMethodId ? { paymentMethodId: row.paymentMethodId } : {}),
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
