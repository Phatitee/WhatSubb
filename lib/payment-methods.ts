// C-07: the labels a user gives to how a bill is paid, and C-26: amounts by those labels.
// A label only ever holds the last four digits. Full card numbers, expiry dates and CVVs are
// refused here, by the API through these same functions, and again by the database.
import { isActiveBill, type Bill } from "./bills";
import { agendaEntries, agendaTotalsByCurrency, forecastMonths } from "./dashboard";

export const PAYMENT_KINDS = ["card", "bank", "wallet", "cash", "other"] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];

/** Card faces. Each is a token drawn by CSS with text that meets AA on it. */
export const PAYMENT_COLORS = ["obsidian", "forest", "lime", "ocean", "violet", "coral", "sand", "slate"] as const;
export type PaymentColor = (typeof PAYMENT_COLORS)[number];

export const PAYMENT_LABEL_MAX = 40;
export const PAYMENT_ISSUER_MAX = 40;
/** As many digits as the last four of a card. One more could be part of a full number. */
export const PAYMENT_TEXT_DIGITS_MAX = 4;

export type PaymentMethod = {
  id: string;
  kind: PaymentKind;
  label: string;
  issuer: string | null;
  last4: string | null;
  color: PaymentColor;
  version: number;
};

export type PaymentMethodInput = Pick<PaymentMethod, "kind" | "label" | "issuer" | "last4" | "color">;

export function isPaymentKind(value: unknown): value is PaymentKind {
  return typeof value === "string" && (PAYMENT_KINDS as readonly string[]).includes(value);
}

export function isPaymentColor(value: unknown): value is PaymentColor {
  return typeof value === "string" && (PAYMENT_COLORS as readonly string[]).includes(value);
}

/** Digits of any script count: ๔ and ４ are as much a card number as 4. */
export function hasPaymentSecret(text: string): boolean {
  const plain = text.normalize("NFKC").replace(/\p{Nd}/gu, "0");
  return (
    (plain.match(/0/g)?.length ?? 0) > PAYMENT_TEXT_DIGITS_MAX ||
    /0{1,2}\s*[/.\-]\s*0{2,4}(?!0)/.test(plain) ||
    /(cvv|cvc|csc|cid)\D{0,6}0/i.test(plain)
  );
}

/** Trimmed text, null when empty, or undefined when it cannot be kept. */
export function cleanPaymentText(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.includes("\0")) return undefined;
  const text = value.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!text) return null;
  return text.length <= max && !hasPaymentSecret(text) ? text : undefined;
}

export function cleanLast4(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  return typeof value === "string" && /^[0-9]{4}$/.test(value) ? value : undefined;
}

/** Sent only when it changed, so bills still save through an API without payment methods. */
export function paymentMethodPayload(
  next: string | null | undefined,
  saved: string | null | undefined,
): { paymentMethodId?: string | null } {
  return (next ?? null) === (saved ?? null) ? {} : { paymentMethodId: next ?? null };
}

// ---------------------------------------------------------------------------
// C-26. Bills are grouped first and every group goes through the existing totals, so the parts
// are whole satang or cents and always add up to the number shown elsewhere.
// ---------------------------------------------------------------------------

type Currency = Bill["currency"];
/** `methodId` is null for bills with no method set. */
export type MethodAmount = { methodId: string | null; amountInMinorUnits: number };
export type MethodSplit = { total: number; rows: MethodAmount[] };
export type MethodForecast = MethodSplit & { months: (MethodSplit & { month: string })[] };

function groupByMethod(bills: readonly Bill[], known?: ReadonlySet<string>) {
  const groups = new Map<string | null, Bill[]>();
  for (const bill of bills) {
    if (!isActiveBill(bill)) continue;
    const id = bill.paymentMethodId;
    const key = id && (!known || known.has(id)) ? id : null;
    const list = groups.get(key);
    if (list) list.push(bill);
    else groups.set(key, [bill]);
  }
  return groups;
}

/** Largest first; bills without a method always come last. */
function toSplit(amounts: ReadonlyMap<string | null, number>): MethodSplit {
  const rows = [...amounts]
    .filter(([, amount]) => amount > 0)
    .map(([methodId, amountInMinorUnits]) => ({ methodId, amountInMinorUnits }))
    .sort(
      (a, b) =>
        Number(a.methodId === null) - Number(b.methodId === null) ||
        b.amountInMinorUnits - a.amountInMinorUnits ||
        String(a.methodId).localeCompare(String(b.methodId)),
    );
  return { total: rows.reduce((sum, row) => sum + row.amountInMinorUnits, 0), rows };
}

function add<K>(map: Map<K, number>, key: K, amount: number) {
  map.set(key, (map.get(key) ?? 0) + amount);
}

/** The parts of "Due in the next 30 days", per currency. */
export function comingByMethod(
  bills: readonly Bill[],
  today: string,
  known?: ReadonlySet<string>,
): Map<Currency, MethodSplit> {
  const amounts = new Map<Currency, Map<string | null, number>>();
  for (const [methodId, own] of groupByMethod(bills, known)) {
    const totals = agendaTotalsByCurrency(agendaEntries(own, today).filter((entry) => entry.date >= today));
    for (const [currency, amount] of totals) {
      const byMethod = amounts.get(currency) ?? new Map<string | null, number>();
      add(byMethod, methodId, amount);
      amounts.set(currency, byMethod);
    }
  }
  return new Map([...amounts].map(([currency, byMethod]) => [currency, toSplit(byMethod)]));
}

/** The parts of the 12-month forecast, as a whole and for each month, per currency. */
export function forecastByMethod(
  bills: readonly Bill[],
  today: string,
  known?: ReadonlySet<string>,
): Map<Currency, MethodForecast> {
  const monthNames = forecastMonths([], today).map(({ month }) => month);
  const sums = new Map<Currency, { all: Map<string | null, number>; months: Map<string | null, number>[] }>();
  for (const [methodId, own] of groupByMethod(bills, known)) {
    forecastMonths(own, today).forEach(({ totals }, index) => {
      for (const [currency, amount] of totals) {
        const sum = sums.get(currency) ?? { all: new Map(), months: monthNames.map(() => new Map()) };
        add(sum.all, methodId, amount);
        add(sum.months[index], methodId, amount);
        sums.set(currency, sum);
      }
    });
  }
  return new Map(
    [...sums].map(([currency, { all, months }]) => [
      currency,
      { ...toSplit(all), months: months.map((own, index) => ({ month: monthNames[index], ...toSplit(own) })) },
    ]),
  );
}
