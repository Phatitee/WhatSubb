import { describe, expect, it } from "vitest";
import {
  GENERAL_TEMPLATES,
  HOME_TEMPLATES,
  applyTemplate,
  billPlace,
  dropBlankName,
  editDraft,
  emptyDraft,
  resolveDraft,
  savedChoice,
  savedDraft,
  type DraftContext,
} from "../../lib/bill-draft";
import type { Bill } from "../../lib/bills";

const WORK = "11111111-1111-4111-8111-111111111111";
const general: DraftContext = { choice: "general", vehicleName: "", renewalType: "" };
const vehicle: DraftContext = { choice: "vehicle", vehicleName: "Civic", renewalType: "" };
const tax: DraftContext = { choice: "vehicle", vehicleName: "Civic", renewalType: "annual_tax" };
const home: DraftContext = { choice: "home", vehicleName: "", renewalType: "" };
const template = (name: string) => [...GENERAL_TEMPLATES, ...HOME_TEMPLATES].find((t) => t.name === name)!;

describe("Bill draft when the bill type changes (plan 6)", () => {
  it("starts as an ordinary monthly THB bill", () => {
    expect(resolveDraft(emptyDraft(), general)).toEqual({ name: "", amount: "", currency: "THB", cycle: "monthly", category: "other", logo: "auto" });
  });

  it("suggests a name, yearly cycle and category for vehicle tax, and never an amount", () => {
    expect(resolveDraft(emptyDraft(), tax)).toEqual({
      name: "Annual vehicle tax · Civic", amount: "", currency: "THB", cycle: "annual", category: "vehicle", logo: "auto",
    });
    // A change of vehicle or type updates what the user has not touched.
    expect(resolveDraft(emptyDraft(), { ...tax, vehicleName: "Jazz", renewalType: "voluntary_insurance" }).name).toBe("Voluntary insurance · Jazz");
  });

  it("leaves Other renewal without a name and without a yearly cycle", () => {
    expect(resolveDraft(emptyDraft(), { ...tax, renewalType: "other" })).toMatchObject({ name: "", cycle: "monthly", category: "vehicle" });
  });

  it("keeps everything the user typed through Vehicle and back", () => {
    let draft = editDraft(emptyDraft(), { name: "ค่าจอดรถ" });
    draft = editDraft(draft, { amount: "500" });
    draft = editDraft(draft, { currency: "USD", cycle: "weekly", category: "education" });
    const typed = { name: "ค่าจอดรถ", amount: "500", currency: "USD", cycle: "weekly", category: "education" };
    for (const context of [general, vehicle, tax, home, { ...general, choice: WORK }, general]) {
      expect(resolveDraft(draft, context)).toMatchObject(typed);
    }
  });

  it("takes back untouched vehicle suggestions when the user leaves Vehicle, and offers them again on return", () => {
    const draft = editDraft(emptyDraft(), { amount: "1155" });
    expect(resolveDraft(draft, tax)).toMatchObject({ name: "Annual vehicle tax · Civic", cycle: "annual" });
    expect(resolveDraft(draft, general)).toMatchObject({ name: "", amount: "1155", cycle: "monthly", category: "other" });
    expect(resolveDraft(draft, tax)).toMatchObject({ name: "Annual vehicle tax · Civic", amount: "1155", cycle: "annual" });
  });

  it("keeps a chosen template in Home and in a space, but not its price on a vehicle bill", () => {
    const draft = applyTemplate(emptyDraft(), template("Netflix"));
    const netflix = { name: "Netflix", amount: "349", cycle: "monthly", category: "subscription", logo: "si:netflix" };
    expect(resolveDraft(draft, general)).toMatchObject(netflix);
    expect(resolveDraft(draft, { ...general, choice: WORK })).toMatchObject(netflix);
    expect(resolveDraft(draft, home)).toMatchObject(netflix);
    expect(resolveDraft(draft, tax)).toMatchObject({ name: "Annual vehicle tax · Civic", amount: "", logo: "auto" });
    expect(resolveDraft(draft, general)).toMatchObject(netflix);
  });

  it("a template replaces the name and price it brings, and only suggests a category", () => {
    let draft = editDraft(emptyDraft(), { name: "Something", amount: "5", category: "education" });
    draft = applyTemplate(draft, template("Spotify Premium"));
    expect(resolveDraft(draft, general)).toMatchObject({ name: "Spotify Premium", amount: "149", category: "education" });
  });

  it("Home templates bring a name, category and cycle but no amount, and keep a typed one", () => {
    expect(HOME_TEMPLATES.map((t) => [t.name, t.cycle])).toEqual([
      ["Rent", "monthly"], ["Electricity", "variable"], ["Water", "variable"], ["Internet", "monthly"],
    ]);
    expect(HOME_TEMPLATES.every((t) => t.amount === undefined && t.category === "home_utilities")).toBe(true);
    expect(resolveDraft(applyTemplate(emptyDraft(), template("Rent")), home)).toMatchObject({ name: "Rent", amount: "", cycle: "monthly", category: "home_utilities" });
    const typed = applyTemplate(editDraft(emptyDraft(), { amount: "12000" }), template("Rent"));
    expect(resolveDraft(typed, home).amount).toBe("12000");
    // A price left over from another template is not carried into the next one.
    const switched = applyTemplate(applyTemplate(emptyDraft(), template("Netflix")), template("Rent"));
    expect(resolveDraft(switched, home).amount).toBe("");
  });

  it("General templates are the subscription ones, with today's prices", () => {
    expect(GENERAL_TEMPLATES.map((t) => [t.name, t.amount])).toEqual([["YouTube Premium", "159"], ["Netflix", "349"], ["Spotify Premium", "149"]]);
  });

  it("an emptied name stays empty while typing and is offered again after the next choice", () => {
    const cleared = editDraft(emptyDraft(), { name: "" });
    expect(resolveDraft(cleared, tax).name).toBe("");
    expect(resolveDraft(dropBlankName(cleared), tax).name).toBe("Annual vehicle tax · Civic");
    expect(resolveDraft(dropBlankName(editDraft(cleared, { name: "My tax" })), tax).name).toBe("My tax");
  });

  it("a space called รถ or Vehicle stuff is an ordinary bill, not a vehicle bill", () => {
    expect(resolveDraft(emptyDraft(), { ...general, choice: WORK })).toMatchObject({ category: "other", cycle: "monthly", name: "" });
  });
});

describe("Editing a saved bill", () => {
  const saved = {
    id: "a", name: "Vehicle tax · Civic", amountInMinorUnits: 115550, currency: "THB", cycle: "annual", category: "other",
    logo: "si:netflix", nextBillingDate: "", vehicleId: "car", vehicleRenewalType: "annual_tax",
  } as Bill;

  it("keeps the saved values, category included, whatever is chosen", () => {
    const expected = { name: "Vehicle tax · Civic", amount: "1155.50", currency: "THB", cycle: "annual", category: "other", logo: "si:netflix" };
    for (const context of [tax, { ...tax, renewalType: "inspection" as const }, general, home]) {
      expect(resolveDraft(savedDraft(saved), context)).toEqual(expected);
    }
  });

  it("opens with the place it was saved in", () => {
    expect(savedChoice(saved)).toBe("vehicle");
    expect(savedChoice({ space: "home" })).toBe("home");
    expect(savedChoice({ space: WORK })).toBe(WORK);
    expect(savedChoice({})).toBe("general");
  });
});

describe("Where the bill is saved", () => {
  it("sends one place, and hidden vehicle fields never leave with another choice", () => {
    expect(billPlace("vehicle", "car", "annual_tax")).toEqual({ vehicleId: "car", vehicleRenewalType: "annual_tax" });
    expect(billPlace("general", "car", "annual_tax")).toEqual({});
    expect(billPlace("home", "car", "annual_tax")).toEqual({ space: "home" });
    expect(billPlace(WORK, "car", "annual_tax")).toEqual({ space: WORK });
  });
});
