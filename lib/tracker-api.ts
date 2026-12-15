import { isValidBill, type Bill } from "./bills";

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

export type TrackerBill = Bill & {
  version?: number;
  nextBillingDateSource?: string | null;
};

export function accountBill(row: TrackerBill): TrackerBill {
  const item = { ...row, nextBillingDate: row.nextBillingDate ?? "" };
  if (
    !isValidBill(item) ||
    !Number.isSafeInteger(row.version) ||
    Number(row.version) < 1
  )
    throw Error("Invalid subscription");
  return item;
}
