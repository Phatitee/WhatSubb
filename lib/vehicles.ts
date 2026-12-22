// C-10–C-15, C-25: vehicle profiles and the bills linked to them.
// A vehicle carries no money or dates of its own: every figure here is read from its bills.
import type { Bill } from "./bills";
import {
  addFractions,
  getNextDueDate,
  isEstimatedBill,
  monthlyAverageFraction,
  roundHalfUpMinorUnits,
  type Fraction,
} from "./cycles";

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

// ---------------------------------------------------------------------------
// Rules over bills. Totals are per currency and only ACTIVE bills count.
// ---------------------------------------------------------------------------

type VehicleBill = Bill;

function isActive(bill: Pick<Bill, "status">) {
  return bill.status === undefined || bill.status === "active";
}

export type CurrencyTotal = {
  currency: Bill["currency"];
  amountInMinorUnits: number;
  /** True when a variable bill's average is part of the total. */
  estimated: boolean;
};

/**
 * Annualised recurring cost: twelve times each bill's monthly average (Feature List,
 * appendix A), summed per currency and rounded once. One-time, closed and inactive bills
 * are left out, so this is a forecast of the yearly burden, not money already paid.
 */
export function vehicleAnnualEstimate(bills: readonly VehicleBill[]): CurrencyTotal[] {
  const sums = new Map<Bill["currency"], { fraction: Fraction; estimated: boolean }>();
  for (const bill of bills) {
    if (!isActive(bill)) continue;
    const monthly = monthlyAverageFraction(bill);
    if (!monthly) continue;
    const yearly: Fraction = { num: monthly.num * BigInt(12), den: monthly.den };
    const previous = sums.get(bill.currency);
    sums.set(bill.currency, {
      fraction: previous ? addFractions(previous.fraction, yearly) : yearly,
      estimated: (previous?.estimated ?? false) || isEstimatedBill(bill),
    });
  }
  return (["THB", "USD"] as const)
    .filter((currency) => sums.has(currency))
    .map((currency) => {
      const { fraction, estimated } = sums.get(currency)!;
      return {
        currency,
        amountInMinorUnits: roundHalfUpMinorUnits(fraction.num, fraction.den),
        estimated,
      };
    });
}

export type VehicleSummary = {
  billCount: number;
  activeCount: number;
  overdueCount: number;
  next: { billId: string; date: string; renewalType: VehicleRenewalType | null } | null;
  annual: CurrencyTotal[];
};

/** What a vehicle card shows: its next renewal, overdue count and yearly estimate. */
export function vehicleSummary(
  bills: readonly VehicleBill[],
  vehicleId: string,
  today: string,
): VehicleSummary {
  const own = bills.filter((bill) => bill.vehicleId === vehicleId);
  const active = own.filter(isActive);
  let overdueCount = 0;
  let next: { bill: VehicleBill; date: string } | null = null;
  for (const bill of active) {
    const due = getNextDueDate(bill, today);
    if (!due) continue;
    if (due < today) {
      overdueCount++;
      continue;
    }
    // A bill due today is still upcoming. Ties go to the name first in order.
    if (!next || due < next.date || (due === next.date && bill.name.localeCompare(next.bill.name) < 0)) {
      next = { bill, date: due };
    }
  }
  return {
    billCount: own.length,
    activeCount: active.length,
    overdueCount,
    next: next
      ? { billId: next.bill.id, date: next.date, renewalType: next.bill.vehicleRenewalType ?? null }
      : null,
    annual: vehicleAnnualEstimate(active),
  };
}

/**
 * Name suggested for a vehicle bill, such as "Vehicle tax · Civic". A name the user typed is
 * kept; only an empty name or the previous suggestion is replaced.
 */
export function suggestVehicleBillName(
  type: VehicleRenewalType,
  vehicleName: string,
  form?: { current: string; lastSuggested: string },
): string {
  const suggestion = `${VEHICLE_RENEWAL_SHORT_LABELS[type]} · ${vehicleName.trim()}`.slice(0, 120);
  if (!form) return suggestion;
  const current = form.current.trim();
  if (!current || current === form.lastSuggested.trim()) return suggestion;
  return form.current;
}

/** Defaults offered when a renewal type is picked. Never an amount or a date. */
export function renewalDefaults(type: VehicleRenewalType): {
  cycle: "annual" | null;
  category: "vehicle";
} {
  const yearly = type !== "maintenance" && type !== "other";
  return { cycle: yearly ? "annual" : null, category: "vehicle" };
}

export type Space = { kind: "all" } | { kind: "vehicles"; vehicleId?: string };

/** Spaces group bills; they never replace category, status or currency filters. */
export function billsInSpace<T extends Pick<Bill, "vehicleId">>(bills: readonly T[], space: Space): T[] {
  if (space.kind === "all") return [...bills];
  if (space.vehicleId) return bills.filter((bill) => bill.vehicleId === space.vehicleId);
  return bills.filter((bill) => bill.vehicleId !== undefined);
}
