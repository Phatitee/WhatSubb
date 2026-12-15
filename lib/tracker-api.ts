import { isValidStoredBill, type Bill, type CustomDueDate } from "./bills";

export class ApiError extends Error {
  constructor(readonly status: number) {
    super("HTTP " + status);
  }
}

export async function api(
  path: string,
  method = "GET",
  body?: object,
  version?: number,
) {
  const response = await fetch("/api/v1" + path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      ...(body && { "Content-Type": "application/json" }),
      ...(version !== undefined && { "If-Match": '"' + version + '"' }),
    },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new ApiError(response.status);
  return response;
}

export type ApiSubscriptionRow = {
  id: string;
  name: string;
  amountInMinorUnits: number;
  currency: Bill["currency"];
  cycle: Bill["cycle"];
  nextBillingDate?: string | null;
  nextBillingDateSource?: string | null;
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
