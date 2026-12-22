import { describe, expect, it } from "vitest";
import { isValidStoredBill, type Bill } from "../../lib/bills";
import { billsInSpace, cleanSpaceName, isReservedSpaceName, sameSpaceName } from "../../lib/spaces";
import { accountBill } from "../../lib/tracker-api";
import { spacePayload } from "../../lib/bill-draft";

const WORK = "11111111-1111-4111-8111-111111111111";
const bill = (id: string, extra: Partial<Bill> = {}): Bill => ({
  id, name: id, amountInMinorUnits: 10000, currency: "THB", cycle: "monthly", nextBillingDate: "", ...extra,
});

describe("Space names (plan 10)", () => {
  it("trims, joins repeated spaces and allows up to 60 characters", () => {
    expect(cleanSpaceName("  Work  ")).toBe("Work");
    expect(cleanSpaceName("Side \n  project")).toBe("Side project");
    expect(cleanSpaceName("ก".repeat(60))).toBe("ก".repeat(60));
    for (const bad of ["", "   ", "x".repeat(61), "a\0b", 5, null]) expect(cleanSpaceName(bad)).toBeUndefined();
    // The same accented name typed two ways is one name.
    expect(cleanSpaceName("Cafe\u0301")).toBe("Caf\u00e9");
  });

  it("keeps the app's own labels for itself", () => {
    for (const name of ["Home", "VEHICLES", "General bill", "All Bills", "manage spaces"]) expect(isReservedSpaceName(name)).toBe(true);
    for (const name of ["Work", "Home office", "รถ", "บ้านแม่"]) expect(isReservedSpaceName(name)).toBe(false);
    expect(sameSpaceName("Work", "WORK")).toBe(true);
  });
});

describe("Bills filter (plan 11)", () => {
  const bills = [
    bill("netflix", { category: "subscription" }),
    bill("tax", { vehicleId: "civic" }),
    bill("rent", { space: "home", category: "home_utilities" }),
    bill("coworking", { space: WORK, category: "subscription" }),
  ];
  const ids = (space: Parameters<typeof billsInSpace>[1]) => billsInSpace(bills, space).map((b) => b.id);

  it("shows every bill once in All Bills and each group on its own", () => {
    expect(ids({ kind: "all" })).toEqual(["netflix", "tax", "rent", "coworking"]);
    expect(ids({ kind: "vehicles" })).toEqual(["tax"]);
    expect(ids({ kind: "vehicles", vehicleId: "civic" })).toEqual(["tax"]);
    expect(ids({ kind: "vehicles", vehicleId: "jazz" })).toEqual([]);
    expect(ids({ kind: "home" })).toEqual(["rent"]);
    expect(ids({ kind: "custom", spaceId: WORK })).toEqual(["coworking"]);
    expect(ids({ kind: "custom", spaceId: "gone" })).toEqual([]);
  });

  it("category filters still apply on top of a group", () => {
    const work = billsInSpace(bills, { kind: "custom", spaceId: WORK });
    expect(work.filter((b) => b.category === "subscription").map((b) => b.id)).toEqual(["coworking"]);
    expect(work.filter((b) => b.category === "home_utilities")).toEqual([]);
  });

  it("a Home & utilities category alone does not put a bill in Home", () => {
    expect(billsInSpace([bill("old", { category: "home_utilities" })], { kind: "home" })).toEqual([]);
  });
});

describe("Space on a stored bill", () => {
  it("reads it from the API and refuses a bill in two places", () => {
    const row = { id: "a", name: "Rent", amountInMinorUnits: 100, currency: "THB" as const, cycle: "monthly" as const, version: 1 };
    expect(accountBill({ ...row, space: "home" }).space).toBe("home");
    expect(accountBill({ ...row, space: null })).not.toHaveProperty("space");
    // An API from before spaces existed sends no field at all.
    expect(accountBill(row)).not.toHaveProperty("space");
    expect(isValidStoredBill(bill("both", { space: "home", vehicleId: "civic" }))).toBe(false);
  });

  it("is sent only when it is set or changed, so ordinary saves work with an older API", () => {
    expect(spacePayload(undefined, null)).toEqual({});
    expect(spacePayload("home", null)).toEqual({ space: "home" });
    expect(spacePayload("home", "home")).toEqual({});
    expect(spacePayload(undefined, "home")).toEqual({ space: null });
    expect(spacePayload(WORK, "home")).toEqual({ space: WORK });
  });
});
