import type { Bill } from "../lib/bills";

export function mixedSchedule(): Bill[] {
  function charge(name: string, amount: number, day: number | null,
    category: Bill["category"] = "subscription", cycle: Bill["cycle"] = "monthly",
    currency: Bill["currency"] = "THB"): Bill {
    return { id: name, name, currency, cycle, category, amountInMinorUnits: amount,
      nextBillingDate: day ? `2026-12-${day}` : "" };
  }
  return [
    charge("Netflix", 34900, 17),
    charge("Spotify", 13900, 18),
    charge("Electricity", 125000, 15, "home_utilities"),
    charge("YouTube", 17900, 21),
    charge("Cloud storage", 120000, 18, "other", "annual"),
    charge("Notion", 1000, 17, "subscription", "monthly", "USD"),
    charge("บริการอินเทอร์เน็ตบ้านและโทรศัพท์มือถือรายเดือน", 59900, null, "home_utilities"),
    charge("Car insurance", 1890000, 29, "other", "annual"),
  ];
}
