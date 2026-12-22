// C-10–C-15, C-25: vehicle profiles and the bills linked to them.
// A vehicle carries no money or dates of its own: every figure here is read from its bills.

export const VEHICLE_RENEWAL_TYPES = [
  "annual_tax",
  "compulsory_insurance",
  "voluntary_insurance",
  "inspection",
  "maintenance",
  "other",
] as const;

export type VehicleRenewalType = (typeof VEHICLE_RENEWAL_TYPES)[number];

export const VEHICLE_RENEWAL_LABELS: Record<VehicleRenewalType, string> = {
  annual_tax: "Vehicle tax",
  compulsory_insurance: "Compulsory insurance (พ.ร.บ.)",
  voluntary_insurance: "Car insurance",
  inspection: "Vehicle inspection (ตรอ.)",
  maintenance: "Scheduled service",
  other: "Other renewal",
};

/** Short label used in suggested bill names, where the full label would be too long. */
export const VEHICLE_RENEWAL_SHORT_LABELS: Record<VehicleRenewalType, string> = {
  annual_tax: "Vehicle tax",
  compulsory_insurance: "Compulsory insurance",
  voluntary_insurance: "Car insurance",
  inspection: "Vehicle inspection",
  maintenance: "Scheduled service",
  other: "Renewal",
};

export const VEHICLE_NAME_MAX = 60;
export const VEHICLE_REGISTRATION_MAX = 20;
export const VEHICLE_MAKE_MODEL_MAX = 80;

export function isVehicleRenewalType(value: unknown): value is VehicleRenewalType {
  return (
    typeof value === "string" &&
    (VEHICLE_RENEWAL_TYPES as readonly string[]).includes(value)
  );
}

export type Vehicle = {
  id: string;
  name: string;
  registration: string | null;
  makeModel: string | null;
  archivedAt: string | null;
  version: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Trims an optional text field. Returns undefined when the value is not acceptable. */
export function cleanOptionalText(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.includes("\0")) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length <= max ? trimmed : undefined;
}

export function cleanVehicleName(value: unknown): string | undefined {
  if (typeof value !== "string" || value.includes("\0")) return undefined;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= VEHICLE_NAME_MAX ? trimmed : undefined;
}
