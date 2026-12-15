export const examples = [
  { slug: "netflix", name: "Netflix", plan: "Standard", amount: 349 },
  { slug: "spotify", name: "Spotify", plan: "Premium Individual", amount: 139 },
  { slug: "youtube", name: "YouTube", plan: "Premium", amount: 179 },
];
export type Bill = {
  id: string;
  name: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  cycle: "monthly" | "annual";
  nextBillingDate: string;
};

export const maxBillAmount = 99_999_999;

export function isValidBillingDate(value: string) {
  if (value === "") return true;
  const parsed = new Date(value + "T00:00:00Z");
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(+parsed) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

export function isValidBill(bill: Partial<Bill> | null | undefined): bill is Bill {
  return (
    bill != null &&
    typeof bill.id === "string" &&
    typeof bill.name === "string" &&
    !!bill.name.trim() &&
    typeof bill.amountInMinorUnits === "number" &&
    Number.isSafeInteger(bill.amountInMinorUnits) &&
    bill.amountInMinorUnits > 0 &&
    bill.amountInMinorUnits <= maxBillAmount * 100 &&
    (bill.currency === "THB" || bill.currency === "USD") &&
    (bill.cycle === "monthly" || bill.cycle === "annual") &&
    typeof bill.nextBillingDate === "string" &&
    isValidBillingDate(bill.nextBillingDate)
  );
}

export function monthlyTotalsByCurrency(bills: readonly Bill[]) {
  const annualMinorByCurrency = new Map<Bill["currency"], number>();
  for (const bill of bills) {
    const annualMinor = bill.amountInMinorUnits * (bill.cycle === "annual" ? 1 : 12);
    const total = annualMinorByCurrency.get(bill.currency) ?? 0;
    annualMinorByCurrency.set(bill.currency, total + annualMinor);
  }
  const monthlyTotals = new Map<Bill["currency"], number>();
  for (const [currency, annualMinor] of annualMinorByCurrency) {
    monthlyTotals.set(currency, annualMinor / 1200);
  }
  return monthlyTotals;
}

export function getUpcomingBills(bills: readonly Bill[], today: string) {
  return bills
    .filter((bill) => bill.nextBillingDate && bill.nextBillingDate >= today)
    .sort((first, second) => first.nextBillingDate.localeCompare(second.nextBillingDate));
}

export function money(amount: number, currency: string) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  }).format(amount);
}
