// Where a bill belongs: a vehicle, Home, one of the user's own spaces, or nowhere.
// Spaces group bills; they never replace category, status or currency, and they carry no
// money or dates.
import type { Bill } from "./bills";

export const HOME_SPACE = "home";
export const SPACE_NAME_MAX = 60;

/** A space the user created. Home and Vehicles are built in and have no record. */
export type BillSpace = { id: string; name: string; version: number };

/** Labels the app uses for its own choices, so a space cannot be mistaken for one of them. */
const RESERVED_NAMES = new Set([
  "general",
  "general bill",
  "general bills",
  "vehicle",
  "vehicles",
  "all vehicles",
  "home",
  "all",
  "all bills",
  "create space",
  "+ create space",
  "manage spaces",
  "none",
]);

/** The name as it is stored: composed characters, single spaces, no space at either end. */
export function cleanSpaceName(value: unknown): string | undefined {
  if (typeof value !== "string" || value.includes("\0")) return undefined;
  const name = value.normalize("NFC").replace(/\s+/g, " ").trim();
  return name.length >= 1 && name.length <= SPACE_NAME_MAX ? name : undefined;
}

export function isReservedSpaceName(name: string): boolean {
  return RESERVED_NAMES.has(name.toLowerCase());
}

export function sameSpaceName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** What the Bills page is showing. "all" is a filter only and is never saved on a bill. */
export type Space =
  | { kind: "all" }
  | { kind: "vehicles"; vehicleId?: string }
  | { kind: "home" }
  | { kind: "custom"; spaceId: string };

export function billsInSpace<T extends Pick<Bill, "vehicleId" | "space">>(bills: readonly T[], space: Space): T[] {
  switch (space.kind) {
    case "all":
      return [...bills];
    case "vehicles":
      return space.vehicleId
        ? bills.filter((bill) => bill.vehicleId === space.vehicleId)
        : bills.filter((bill) => bill.vehicleId !== undefined);
    case "home":
      return bills.filter((bill) => bill.space === HOME_SPACE);
    case "custom":
      return bills.filter((bill) => bill.space === space.spaceId);
  }
}
