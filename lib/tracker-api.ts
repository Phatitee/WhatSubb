import { isValidBill, type Bill } from "./bills";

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
