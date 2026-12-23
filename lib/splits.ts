// Splitting a bill with friends: shares, billing periods and the message the owner sends.
// Everything is integer minor units. A split never changes the bill, its payments or the forecast.
import type { Bill } from "./bills";
import { addDaysIso, advanceDueDate, getNextDueDate, type BillingCycle } from "./cycles";
import { rangeEntries } from "./dashboard";
import type { SplitCollection, SplitShare } from "./splits-api";

export const SPLIT_LEAD_DEFAULT = 3;
export const SPLIT_LEAD_MAX = 30;
export const SPLIT_MEMBERS_MAX = 20;
export const MEMBER_NAME_MAX = 40;

export type SplitMode = "equal" | "custom";
export type ShareStatus = "unpaid" | "paid" | "skipped";

export function isSplitMode(value: unknown): value is SplitMode {
  return value === "equal" || value === "custom";
}

export function isShareStatus(value: unknown): value is ShareStatus {
  return value === "unpaid" || value === "paid" || value === "skipped";
}

/**
 * A friend's display name. Contact details are not wanted here, so an email address or a phone
 * number typed as a name is refused.
 */
export function cleanMemberName(value: unknown): string | undefined {
  if (typeof value !== "string" || /[\u0000-\u0008\u000e-\u001f\u007f]/.test(value)) return undefined;
  const name = value.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!name || name.length > MEMBER_NAME_MAX) return undefined;
  if (/\S+@\S+\.\S+/.test(name) || name.replace(/\D/g, "").length >= 8) return undefined;
  return name;
}

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

export type SplitAmounts = { owner: number; friends: number[] };

/** The same whole number of satang for each friend; the owner takes what is left over. */
export function splitEqually(total: number, friendCount: number): SplitAmounts | null {
  const each = Math.floor(total / (friendCount + 1));
  if (friendCount < 1 || each < 1) return null;
  return { owner: total - each * friendCount, friends: Array<number>(friendCount).fill(each) };
}

/**
 * Divides another total the way an existing split is divided. Used for the baht amount the
 * owner enters for a bill in another currency; nothing is converted.
 */
export function splitLike(total: number, owner: number, friends: readonly number[]): SplitAmounts | null {
  const each = friends[0];
  const equal = friends.every((amount) => amount === each) && owner >= each && owner - each <= friends.length;
  if (equal) return splitEqually(total, friends.length);
  const whole = friends.reduce((sum, amount) => sum + amount, owner);
  const shares = friends.map((amount) => Number((BigInt(total) * BigInt(amount)) / BigInt(whole)));
  if (!shares.length || shares.some((amount) => amount < 1)) return null;
  return { owner: total - shares.reduce((sum, amount) => sum + amount, 0), friends: shares };
}

export type PlannedShare = { memberId: string; amountInMinorUnits: number; status: ShareStatus };
export type SharePlan =
  | { ok: true; owner: number; shares: PlannedShare[] }
  | { ok: false; reason: "mismatch" | "too_small" | "paid_exceeds" };

/**
 * The shares of one period. On an update, a share already marked paid stays exactly as it was,
 * and the owner's share takes the difference, so the shares always equal the bill.
 */
export function planShares(input: {
  total: number;
  mode: SplitMode;
  ownerAmount: number | null;
  members: readonly { id: string; amountInMinorUnits: number | null }[];
  existing: readonly PlannedShare[];
}): SharePlan {
  const { total, members } = input;
  const existing = new Map(input.existing.map((share) => [share.memberId, share]));
  const active = new Set(members.map((member) => member.id));
  const paidByRemoved = input.existing.filter((share) => share.status === "paid" && !active.has(share.memberId));

  let amountFor: (member: { amountInMinorUnits: number | null }) => number;
  if (input.mode === "custom") {
    const sum = members.reduce((acc, member) => acc + (member.amountInMinorUnits ?? 0), input.ownerAmount ?? 0);
    if (sum !== total) return { ok: false, reason: "mismatch" };
    amountFor = (member) => member.amountInMinorUnits ?? 0;
  } else {
    // A friend who paid and was then removed still counts as a person for this period.
    const each = Math.floor(total / (members.length + paidByRemoved.length + 1));
    amountFor = () => each;
  }

  const shares: PlannedShare[] = [
    ...members.map((member) => {
      const before = existing.get(member.id);
      return before?.status === "paid"
        ? { memberId: before.memberId, amountInMinorUnits: before.amountInMinorUnits, status: before.status }
        : { memberId: member.id, amountInMinorUnits: amountFor(member), status: before?.status ?? "unpaid" };
    }),
    ...paidByRemoved.map(({ memberId, amountInMinorUnits, status }) => ({ memberId, amountInMinorUnits, status })),
  ];
  if (shares.some((share) => share.amountInMinorUnits < 1)) return { ok: false, reason: "too_small" };
  const owner = total - shares.reduce((sum, share) => sum + share.amountInMinorUnits, 0);
  if (owner < 0) return { ok: false, reason: "paid_exceeds" };
  return { ok: true, owner, shares };
}

export type ShareTotals = { expected: number; collected: number; outstanding: number; unpaidCount: number };

/** Totals of shares in one currency. A skipped share is not expected this period. */
export function shareTotals(shares: readonly { status: ShareStatus; amountInMinorUnits: number }[]): ShareTotals {
  const totals: ShareTotals = { expected: 0, collected: 0, outstanding: 0, unpaidCount: 0 };
  for (const share of shares) {
    if (share.status === "skipped") continue;
    totals.expected += share.amountInMinorUnits;
    if (share.status === "paid") totals.collected += share.amountInMinorUnits;
    else {
      totals.outstanding += share.amountInMinorUnits;
      totals.unpaidCount += 1;
    }
  }
  return totals;
}

export type Money = { currency: "THB" | "USD"; amountInMinorUnits: number };

/** What a friend is asked to pay: the baht amount once the owner entered one. */
export function shareMoney(
  collection: Pick<SplitCollection, "currency">,
  share: Pick<SplitShare, "amountInMinorUnits" | "thbAmountInMinorUnits">,
): Money {
  return share.thbAmountInMinorUnits === null
    ? { currency: collection.currency, amountInMinorUnits: share.amountInMinorUnits }
    : { currency: "THB", amountInMinorUnits: share.thbAmountInMinorUnits };
}

/** One total per currency; amounts in different currencies are never added. */
function totalsByCurrency(items: readonly { collection: SplitCollection; share: SplitShare }[]): Money[] {
  const totals = new Map<Money["currency"], number>();
  for (const { collection, share } of items) {
    const money = shareMoney(collection, share);
    totals.set(money.currency, (totals.get(money.currency) ?? 0) + money.amountInMinorUnits);
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amountInMinorUnits]) => ({ currency, amountInMinorUnits }));
}

/** The figures of a split. `collections` is newest first, as the API returns it. */
export function splitSummary(collections: readonly SplitCollection[]) {
  const [current, ...earlier] = collections;
  const open = (collection: SplitCollection) =>
    collection.shares.filter((share) => share.status === "unpaid").map((share) => ({ collection, share }));
  // Older debts stay separate lines with their own amount; they are never added to a new share.
  const carried = earlier.flatMap(open);
  return {
    current: current ?? null,
    carried,
    carriedTotal: totalsByCurrency(carried),
    /** The owner's own share this period. */
    yours: current
      ? ({
          currency: current.thbOwnerAmountInMinorUnits === null ? current.currency : "THB",
          amountInMinorUnits: current.thbOwnerAmountInMinorUnits ?? current.ownerAmountInMinorUnits,
        } satisfies Money)
      : null,
    /** Paid back this period. */
    collected: totalsByCurrency(
      current ? current.shares.filter((share) => share.status === "paid").map((share) => ({ collection: current, share })) : [],
    ),
    /** Everything still unpaid, earlier periods included. */
    outstanding: totalsByCurrency([...(current ? open(current) : []), ...carried]),
  };
}

// ---------------------------------------------------------------------------
// Billing periods
// ---------------------------------------------------------------------------

export type PlannedCollection = { dueDate: string; amountInMinorUnits: number };

/** The bill's charges up to a date, from the same calculation the forecast uses. */
export function chargesThrough(bill: Bill, today: string, through: string): PlannedCollection[] {
  const first = getNextDueDate(bill, today);
  if (!first || first > through) return [];
  return rangeEntries([bill], first, addDaysIso(through, 1)).flatMap((entry) =>
    entry.amountInMinorUnits ? [{ dueDate: entry.date, amountInMinorUnits: entry.amountInMinorUnits }] : [],
  );
}

/** A new split starts with the next charge, or with the last one when no charge is close. */
export function splitStartsOn(bill: Bill, today: string, leadDays: number): string {
  const charges = chargesThrough(bill, today, addDaysIso(today, leadDays));
  return (charges.find((charge) => charge.dueDate >= today) ?? charges.at(-1))?.dueDate ?? today;
}

/** Collecting starts after the previous charge, so only one period is upcoming at a time. */
export function maxLeadDays(bill: Pick<Bill, "cycle" | "cycleInterval">): number {
  if (bill.cycle === "weekly") return 6;
  const monthly =
    bill.cycle === "monthly" || bill.cycle === "variable" || bill.cycle === "installments" ||
    (bill.cycle === "every_n_months" && (bill.cycleInterval ?? 1) === 1);
  return monthly ? 27 : SPLIT_LEAD_MAX;
}

/**
 * Which periods to create, given the ones that exist. The answer depends only on its input, so
 * asking again after creating them returns nothing.
 */
export function planCollections(input: {
  bill: Bill;
  today: string;
  leadDays: number;
  startsOn: string;
  /** Existing periods, oldest first. `paid` means the bill's own charge was recorded as paid. */
  collections: readonly { dueDate: string; paid: boolean }[];
}): { move: { from: string; to: string } | null; create: PlannedCollection[] } {
  const { bill, today, collections } = input;
  const horizon = addDaysIso(today, input.leadDays);
  const latest = collections.at(-1);
  const charges = chargesThrough(bill, today, latest && latest.dueDate > horizon ? latest.dueDate : horizon);

  let move: { from: string; to: string } | null = null;
  const next = getNextDueDate(bill, today);
  if (latest && !latest.paid && next && !charges.some((c) => c.dueDate === latest.dueDate)) {
    // The bill's date was corrected after this period was created: move the period with it. A
    // date one full cycle later is the next charge, which gets a period of its own.
    const following = advanceDueDate(bill, latest.dueDate);
    const previous = collections.at(-2);
    if ((!following || next < following) && (!previous || next > previous.dueDate)) {
      move = { from: latest.dueDate, to: next };
    }
  }
  const last = move?.to ?? latest?.dueDate;
  const create = charges.filter(
    (c) => c.dueDate <= horizon && c.dueDate >= input.startsOn && (!last || c.dueDate > last),
  );
  return { move, create };
}

// ---------------------------------------------------------------------------
// Text for friends. The owner sends it; WhatSubb never messages anyone.
// ---------------------------------------------------------------------------

const THAI_MONTHS = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม",
] as const;

/** These cycles can charge more than once in a month, so the month alone is not enough. */
export function periodNeedsDay(cycle: BillingCycle): boolean {
  return cycle === "weekly" || cycle === "custom_dates";
}

function thaiPeriodName(cycle: BillingCycle, dueDate: string): string {
  const month = THAI_MONTHS[Number(dueDate.slice(5, 7)) - 1];
  return periodNeedsDay(cycle) ? `รอบ ${Number(dueDate.slice(8, 10))} ${month}` : `เดือน${month}`;
}

/** The billing period with its Buddhist-era year, for the QR image. */
export function thaiPeriod(cycle: BillingCycle, dueDate: string): string {
  return `${thaiPeriodName(cycle, dueDate)} ${Number(dueDate.slice(0, 4)) + 543}`;
}

export function bahtAmount(satang: number): string {
  const whole = String(Math.floor(satang / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${whole}.${String(satang % 100).padStart(2, "0")}`;
}

export function shareMessage(input: {
  service: string;
  cycle: BillingCycle;
  dueDate: string;
  amountInMinorUnits: number;
  /** "คนละ" is only true when every friend pays the same. */
  everyoneSame: boolean;
}): string {
  const each = input.everyoneSame ? "คนละ" : "ส่วนของคุณ";
  return `ค่า ${input.service} ${thaiPeriodName(input.cycle, input.dueDate)} ${each} ${bahtAmount(input.amountInMinorUnits)} บาท สแกน QR นี้ได้เลย ขอบคุณนะ`;
}
