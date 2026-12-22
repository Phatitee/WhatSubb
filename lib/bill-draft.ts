// What the manual bill form shows while the user changes the bill type. Values come in layers:
// what the user entered always wins, then what the current choice suggests, then a template,
// then the plain defaults. Nothing the user typed is ever replaced by a suggestion, and a
// suggestion goes away with the choice that made it.
import {
  DEFAULT_BILL_CATEGORY,
  type Bill,
  type BillCategory,
  type BillingCycle,
} from "./bills";
import { HOME_SPACE } from "./spaces";
import { renewalDefaults, suggestVehicleBillName, type VehicleRenewalType } from "./vehicles";

/** "general", "vehicle", "home", or the id of one of the user's spaces. */
export type BillChoice = string;
export const GENERAL_CHOICE = "general";
export const VEHICLE_CHOICE = "vehicle";

export type DraftFields = {
  name: string;
  amount: string;
  currency: Bill["currency"];
  cycle: BillingCycle;
  category: BillCategory;
  /** "auto", "domain" or a bundled logo such as "si:netflix". */
  logo: string;
};

export type BillDraft = { user: Partial<DraftFields>; template: Partial<DraftFields> };

export type DraftContext = {
  choice: BillChoice;
  vehicleName: string;
  renewalType: VehicleRenewalType | "";
};

export type BillTemplate = {
  name: string;
  amount?: string;
  currency?: Bill["currency"];
  category: BillCategory;
  cycle: BillingCycle;
  logo?: string;
};

export const GENERAL_TEMPLATES: readonly BillTemplate[] = [
  { name: "YouTube Premium", amount: "159", currency: "THB", category: "subscription", cycle: "monthly", logo: "si:youtube" },
  { name: "Netflix", amount: "349", currency: "THB", category: "subscription", cycle: "monthly", logo: "si:netflix" },
  { name: "Spotify Premium", amount: "149", currency: "THB", category: "subscription", cycle: "monthly", logo: "si:spotify" },
];

/** Household bills differ from home to home, so these never fill in an amount. */
export const HOME_TEMPLATES: readonly BillTemplate[] = [
  { name: "Rent", category: "home_utilities", cycle: "monthly" },
  { name: "Electricity", category: "home_utilities", cycle: "variable" },
  { name: "Water", category: "home_utilities", cycle: "variable" },
  { name: "Internet", category: "home_utilities", cycle: "monthly" },
];

/** The first-bill shortcuts on an empty Schedule. */
export const STARTER_TEMPLATES = {
  Netflix: GENERAL_TEMPLATES[1],
  "Electricity (MEA)": {
    name: "Electricity (MEA)", amount: "1800", currency: "THB", category: "home_utilities", cycle: "variable",
  },
} satisfies Record<string, BillTemplate>;

const DEFAULTS: DraftFields = {
  name: "",
  amount: "",
  currency: "THB",
  cycle: "monthly",
  category: DEFAULT_BILL_CATEGORY,
  logo: "auto",
};

export function emptyDraft(): BillDraft {
  return { user: {}, template: {} };
}

export function formatMinorInput(minor?: number): string {
  if (minor === undefined) return "";
  const whole = Math.floor(minor / 100);
  const frac = minor % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, "0")}`;
}

/** A saved bill's values count as the user's own, so no suggestion replaces them. */
export function savedDraft(bill: Bill): BillDraft {
  return {
    user: {
      name: bill.name,
      amount: formatMinorInput(bill.amountInMinorUnits),
      currency: bill.currency,
      cycle: bill.cycle,
      category: bill.category ?? DEFAULT_BILL_CATEGORY,
      logo: bill.logo?.startsWith("domain:") ? "domain" : (bill.logo ?? "auto"),
    },
    template: {},
  };
}

export function editDraft(draft: BillDraft, values: Partial<DraftFields>): BillDraft {
  return { ...draft, user: { ...draft.user, ...values } };
}

/** An emptied name asks for a suggestion again, but only once the user makes another choice. */
export function dropBlankName(draft: BillDraft): BillDraft {
  if (draft.user.name === undefined || draft.user.name.trim()) return draft;
  const { name: _blank, ...user } = draft.user;
  return { ...draft, user };
}

/** Choosing a template replaces what it brings. A category the user set stays. */
export function applyTemplate(draft: BillDraft, template: BillTemplate): BillDraft {
  const brought: Partial<DraftFields> = { logo: "auto", ...template };
  const user = { ...draft.user };
  for (const key of Object.keys(brought) as (keyof DraftFields)[]) {
    if (key !== "category") delete user[key];
  }
  return { user, template: brought };
}

function suggestions(context: DraftContext): Partial<DraftFields> {
  if (context.choice !== VEHICLE_CHOICE) return {};
  const { renewalType, vehicleName } = context;
  const suggested: Partial<DraftFields> = { category: "vehicle" };
  if (!renewalType) return suggested;
  const { cycle } = renewalDefaults(renewalType);
  if (cycle) suggested.cycle = cycle;
  // "Other renewal" says nothing about what the bill is, so the user names it.
  if (renewalType !== "other" && vehicleName) suggested.name = suggestVehicleBillName(renewalType, vehicleName);
  return suggested;
}

export function resolveDraft(draft: BillDraft, context: DraftContext): DraftFields {
  return {
    ...DEFAULTS,
    ...(context.choice === HOME_SPACE ? { category: "home_utilities" as const } : {}),
    // A streaming template's name and price mean nothing on a vehicle bill.
    ...(context.choice === VEHICLE_CHOICE ? {} : draft.template),
    ...suggestions(context),
    ...draft.user,
  };
}

/** The choice an existing bill opens with. */
export function savedChoice(bill: Pick<Bill, "vehicleId" | "space">): BillChoice {
  if (bill.vehicleId) return VEHICLE_CHOICE;
  return bill.space ?? GENERAL_CHOICE;
}

/** Where the bill is saved. Vehicle details left in the draft never leave with another choice. */
export function billPlace(
  choice: BillChoice,
  vehicleId: string,
  renewalType: VehicleRenewalType | "",
): Pick<Bill, "vehicleId" | "vehicleRenewalType" | "space"> {
  if (choice === VEHICLE_CHOICE) {
    return vehicleId ? { vehicleId, ...(renewalType ? { vehicleRenewalType: renewalType } : {}) } : {};
  }
  return choice === GENERAL_CHOICE ? {} : { space: choice };
}

/**
 * The web app and the API are released separately, and an API without spaces refuses the field.
 * It is sent only when it is set or changed, so ordinary bills save either way.
 */
export function spacePayload(next: string | undefined, saved: string | null | undefined): { space?: string | null } {
  return (next ?? null) === (saved ?? null) ? {} : { space: next ?? null };
}
