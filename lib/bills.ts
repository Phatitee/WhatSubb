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
export function money(amount: number, currency: string) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  }).format(amount);
}
