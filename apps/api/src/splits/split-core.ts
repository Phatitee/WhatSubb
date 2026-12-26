import type { Pool, PoolClient } from "pg";
import type { Bill } from "../../../../lib/bills";
import { addDaysIso, formatMinorUnits, getNextDueDate, occurrenceAmountInMinorUnits } from "../../../../lib/cycles";
import { formatDate as formatLocaleDate, formatMoney as formatLocaleMoney } from "../../../../lib/i18n";
import {
  chargesThrough,
  planCollections,
  planShares,
  splitLike,
  type PlannedShare,
  type SharePlan,
  type ShareStatus,
  type SplitMode,
} from "../../../../lib/splits";
import type { SplitCollection, SplitMember, SplitShare } from "../../../../lib/splits-api";
import { accountLocale, insertNotification } from "../discovery/discovery-core";
import { syncSplitReminders, todayInTimeZone } from "../reminders";
import { transaction } from "../shared";
import { loadOwnedSubscription, type SubscriptionRow } from "../tracker";

// Billing periods of split bills. Every change locks the bill first, then its split, in that
// order everywhere, so the job and the owner cannot deadlock or both create a period.

type Db = Pool | PoolClient;

export type SplitRow = {
  id: string;
  mode: SplitMode;
  leadDays: number;
  ownerAmountInMinorUnits: number | null;
  startsOn: string;
  active: boolean;
  version: number;
};

export function toBill(row: SubscriptionRow): Bill {
  return {
    id: row.id,
    name: row.name,
    amountInMinorUnits: row.amountInMinorUnits,
    currency: row.currency,
    cycle: row.cycle,
    nextBillingDate: row.nextBillingDate ?? "",
    billingAnchorDay: row.billingAnchorDay ?? undefined,
    trialEndDate: row.trialEndDate ?? undefined,
    cycleInterval: row.cycleInterval ?? undefined,
    installmentsTotal: row.installmentsTotal ?? undefined,
    installmentsPaid: row.installmentsPaid ?? undefined,
    variableRecentAmounts: row.variableRecentAmounts ?? undefined,
    customDates: row.customDates ?? undefined,
    status: row.status,
  };
}

export async function loadSplit(
  db: Db,
  accountId: string,
  subscriptionId: string,
  locked = false,
): Promise<SplitRow | null> {
  const { rows } = await db.query<SplitRow>(
    `SELECT id, mode, lead_days AS "leadDays",
            owner_amount_in_minor_units::float8 AS "ownerAmountInMinorUnits",
            starts_on::text AS "startsOn", ended_at IS NULL AS active, version
     FROM bill_splits WHERE account_id = $1 AND subscription_id = $2 ${locked ? "FOR UPDATE" : ""}`,
    [accountId, subscriptionId],
  );
  return rows[0] ?? null;
}

export async function loadMembers(db: Db, accountId: string, splitId: string): Promise<SplitMember[]> {
  const { rows } = await db.query<SplitMember>(
    `SELECT id, name, amount_in_minor_units::float8 AS "amountInMinorUnits"
     FROM bill_split_members
     WHERE account_id = $1 AND split_id = $2 AND removed_at IS NULL ORDER BY position, created_at, id`,
    [accountId, splitId],
  );
  return rows;
}

export type StoredCollection = SplitCollection & {
  /** The amount recorded as paid to the provider for this charge, once the bill was marked paid. */
  paidAmountInMinorUnits: number | null;
  paidCurrency: "THB" | "USD" | null;
};

/** Every period of a split, oldest first. */
export async function loadCollections(
  db: Db,
  accountId: string,
  subscriptionId: string,
  splitId: string,
): Promise<StoredCollection[]> {
  const { rows } = await db.query<Omit<StoredCollection, "shares">>(
    `SELECT c.id, c.due_date::text AS "dueDate", c.currency,
            c.amount_in_minor_units::float8 AS "amountInMinorUnits",
            c.owner_amount_in_minor_units::float8 AS "ownerAmountInMinorUnits",
            c.thb_amount_in_minor_units::float8 AS "thbAmountInMinorUnits",
            c.thb_owner_amount_in_minor_units::float8 AS "thbOwnerAmountInMinorUnits",
            p.amount_in_minor_units::float8 AS "paidAmountInMinorUnits", p.currency AS "paidCurrency"
     FROM bill_collections c
     LEFT JOIN payments p
       ON p.account_id = c.account_id AND p.subscription_id = $2 AND p.scheduled_due_date = c.due_date
     WHERE c.account_id = $1 AND c.split_id = $3 ORDER BY c.due_date`,
    [accountId, subscriptionId, splitId],
  );
  if (!rows.length) return [];
  const { rows: shares } = await db.query<SplitShare & { collectionId: string }>(
    `SELECT h.id, h.collection_id AS "collectionId", h.member_id AS "memberId", m.name,
            h.amount_in_minor_units::float8 AS "amountInMinorUnits",
            h.thb_amount_in_minor_units::float8 AS "thbAmountInMinorUnits", h.status
     FROM bill_collection_shares h
     JOIN bill_split_members m ON m.account_id = h.account_id AND m.id = h.member_id
     WHERE h.account_id = $1 AND h.collection_id = ANY($2)
     ORDER BY m.position, m.created_at, m.id`,
    [accountId, rows.map((row) => row.id)],
  );
  const byCollection = new Map<string, SplitShare[]>(rows.map((row) => [row.id, []]));
  for (const { collectionId, ...share } of shares) byCollection.get(collectionId)?.push(share);
  return rows.map((row) => ({ ...row, shares: byCollection.get(row.id) ?? [] }));
}

function due(bill: Bill, split: SplitRow, today: string, collections: readonly StoredCollection[]) {
  if (!split.active || (bill.status ?? "active") !== "active") return { move: null, create: [] };
  return planCollections({
    bill,
    today,
    leadDays: split.leadDays,
    startsOn: split.startsOn,
    collections: collections.map((c) => ({ dueDate: c.dueDate, paid: c.paidAmountInMinorUnits !== null })),
  });
}

export type EnsureResult = { created: number; moved: number };

/**
 * Creates the periods that are due. The caller holds the locks on the bill and the split. Safe
 * to run any number of times: the plan is empty once the periods exist, and the unique key on
 * (split, due date) is the last guard.
 */
export async function ensureCollections(
  db: PoolClient,
  accountId: string,
  subscription: SubscriptionRow,
  split: SplitRow,
  today: string,
  now: Date,
): Promise<EnsureResult> {
  const bill = toBill(subscription);
  const collections = await loadCollections(db, accountId, bill.id, split.id);
  const { move, create } = due(bill, split, today, collections);
  const result: EnsureResult = { created: 0, moved: 0 };
  if (move) {
    await db.query(
      `UPDATE bill_collections SET due_date = $3, version = version + 1, updated_at = $4
       WHERE account_id = $1 AND id = $2`,
      [accountId, collections.at(-1)!.id, move.to, now],
    );
    result.moved = 1;
  }
  const members = create.length ? await loadMembers(db, accountId, split.id) : [];
  const locale = create.length ? await accountLocale(db, accountId) : "en";
  for (const charge of create) {
    const plan = planShares({
      total: charge.amountInMinorUnits,
      mode: split.mode,
      ownerAmount: split.ownerAmountInMinorUnits,
      members,
      existing: [],
    });
    if (!plan.ok) {
      // Never guess new custom amounts. Ask the owner, and create nothing until they decide.
      const totalStr =
        locale === "th"
          ? formatLocaleMoney(charge.amountInMinorUnits, bill.currency, "th")
          : formatMinorUnits(charge.amountInMinorUnits, bill.currency);
      await insertNotification(db, accountId, {
        kind: "split_amounts",
        title: locale === "th" ? `ตรวจสอบยอดหารของบิล ${bill.name}` : `Check how ${bill.name} is split`,
        body: locale === "th"
          ? `ยอดที่แบ่งไว้ไม่ตรงกับยอดบิล ${totalStr} รอบเก็บเงินถัดไปจะเริ่มหลังคุณอัปเดตยอดแล้ว`
          : `The amounts no longer add up to ${totalStr}. The next collection starts after you update them.`,
        subscriptionId: bill.id,
        dedupeKey: `split-amounts:${split.id}:${charge.dueDate}`,
      }, now);
      break;
    }
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO bill_collections
         (account_id, split_id, due_date, currency, amount_in_minor_units, owner_amount_in_minor_units, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$7)
       ON CONFLICT (split_id, due_date) DO NOTHING RETURNING id`,
      [accountId, split.id, charge.dueDate, bill.currency, charge.amountInMinorUnits, plan.owner, now],
    );
    if (!rows.length) continue;
    await insertShares(db, accountId, rows[0].id, plan.shares, null);
    await insertNotification(db, accountId, {
      kind: "split_ready",
      title: locale === "th" ? `ถึงเวลาเก็บเงินหารบิล ${bill.name}` : `Time to collect for ${bill.name}`,
      body: locale === "th"
        ? `รอบบิลวันที่ ${formatLocaleDate(charge.dueDate, "th")} เปิดบิลเพื่อส่ง QR ให้เพื่อนแต่ละคน`
        : `The charge is on ${charge.dueDate}. Open the bill to send each friend a QR.`,
      subscriptionId: bill.id,
      dedupeKey: `split-ready:${rows[0].id}`,
    }, now);
    result.created += 1;
  }
  if (result.created || result.moved) await syncSplitReminders(db, accountId, bill.id, now);
  return result;
}

async function insertShares(
  db: PoolClient,
  accountId: string,
  collectionId: string,
  shares: readonly PlannedShare[],
  thb: ReadonlyMap<string, number> | null,
) {
  await db.query(
    `INSERT INTO bill_collection_shares
       (account_id, collection_id, member_id, amount_in_minor_units, thb_amount_in_minor_units)
     SELECT $1, $2, s.member_id, s.amount, s.thb
     FROM unnest($3::uuid[], $4::bigint[], $5::bigint[]) AS s (member_id, amount, thb)
     ON CONFLICT (collection_id, member_id) DO UPDATE
     SET amount_in_minor_units = EXCLUDED.amount_in_minor_units,
         thb_amount_in_minor_units = EXCLUDED.thb_amount_in_minor_units`,
    [
      accountId, collectionId,
      shares.map((s) => s.memberId),
      shares.map((s) => s.amountInMinorUnits),
      shares.map((s) => thb?.get(s.memberId) ?? null),
    ],
  );
}

// ---------------------------------------------------------------------------
// Changing the current period
// ---------------------------------------------------------------------------

type PeriodBase = { owner: number; shares: PlannedShare[] };
export type PeriodPlan =
  | (PeriodBase & { ok: true; total: number; currency: "THB" | "USD"; thb: ThbPlan | null })
  | { ok: false; reason: "mismatch" | "too_small" | "paid_exceeds" | "currency" };
type ThbPlan = { total: number; owner: number; shares: Map<string, number> };

/** Divides the baht total the owner entered the way the period is divided; paid shares stay. */
export function planThb(
  total: number,
  base: PeriodBase,
  existing: readonly SplitShare[],
): ({ ok: true } & ThbPlan) | { ok: false; reason: "too_small" | "paid_exceeds" } {
  const split = splitLike(total, base.owner, base.shares.map((s) => s.amountInMinorUnits));
  if (!split) return { ok: false, reason: "too_small" };
  const before = new Map(existing.map((s) => [s.memberId, s]));
  const shares = new Map(
    base.shares.map((share, i) => {
      const old = before.get(share.memberId);
      const kept = old?.status === "paid" ? old.thbAmountInMinorUnits : null;
      return [share.memberId, kept ?? split.friends[i]] as const;
    }),
  );
  const owner = total - [...shares.values()].reduce((sum, amount) => sum + amount, 0);
  return owner < 0 ? { ok: false, reason: "paid_exceeds" } : { ok: true, total, owner, shares };
}

/** What the current period would be with today's price and friends. */
export function planPeriodUpdate(
  bill: Bill,
  split: SplitRow,
  members: readonly SplitMember[],
  current: StoredCollection,
): PeriodPlan {
  // Once the charge was recorded as paid, that amount is the real one, not the bill's next price.
  const recorded = current.paidAmountInMinorUnits !== null && current.paidCurrency !== null;
  const currency = recorded ? current.paidCurrency! : bill.currency;
  const total = recorded ? current.paidAmountInMinorUnits! : occurrenceAmountInMinorUnits(bill, current.dueDate);
  const paid = current.shares.some((share) => share.status === "paid");
  if (currency !== current.currency && paid) return { ok: false, reason: "currency" };
  const plan: SharePlan = planShares({
    total,
    mode: split.mode,
    ownerAmount: split.ownerAmountInMinorUnits,
    members,
    existing: current.shares,
  });
  if (!plan.ok) return plan;
  let thb: ThbPlan | null = null;
  if (currency !== "THB" && currency === current.currency && current.thbAmountInMinorUnits !== null) {
    const converted = planThb(current.thbAmountInMinorUnits, plan, current.shares);
    if (!converted.ok) return converted;
    thb = converted;
  }
  return { ok: true, total, currency, owner: plan.owner, shares: plan.shares, thb };
}

export function periodDiffers(current: StoredCollection, plan: Extract<PeriodPlan, { ok: true }>): boolean {
  if (
    plan.total !== current.amountInMinorUnits ||
    plan.currency !== current.currency ||
    plan.owner !== current.ownerAmountInMinorUnits ||
    plan.shares.length !== current.shares.length
  )
    return true;
  const now = new Map(current.shares.map((share) => [share.memberId, share.amountInMinorUnits]));
  return plan.shares.some((share) => now.get(share.memberId) !== share.amountInMinorUnits);
}

export async function applyPeriodPlan(
  db: PoolClient,
  accountId: string,
  current: StoredCollection,
  plan: Extract<PeriodPlan, { ok: true }>,
  now: Date,
) {
  await db.query(
    `UPDATE bill_collections
     SET currency = $3, amount_in_minor_units = $4, owner_amount_in_minor_units = $5,
         thb_amount_in_minor_units = $6, thb_owner_amount_in_minor_units = $7,
         version = version + 1, updated_at = $8
     WHERE account_id = $1 AND id = $2`,
    [accountId, current.id, plan.currency, plan.total, plan.owner, plan.thb?.total ?? null, plan.thb?.owner ?? null, now],
  );
  await db.query(
    `DELETE FROM bill_collection_shares
     WHERE account_id = $1 AND collection_id = $2 AND NOT (member_id = ANY($3::uuid[]))`,
    [accountId, current.id, plan.shares.map((share) => share.memberId)],
  );
  await insertShares(db, accountId, current.id, plan.shares, plan.thb?.shares ?? null);
}

export async function setShareStatus(
  db: PoolClient,
  accountId: string,
  shareId: string,
  status: ShareStatus,
  now: Date,
) {
  await db.query(
    `UPDATE bill_collection_shares
     SET status = $3, settled_at = CASE WHEN $3 = 'unpaid' THEN NULL ELSE COALESCE(settled_at, $4) END
     WHERE account_id = $1 AND id = $2`,
    [accountId, shareId, status, now],
  );
}

// ---------------------------------------------------------------------------
// The job
// ---------------------------------------------------------------------------

/** Creates what is due for one bill. Reads first, and only locks when there is work. */
export async function syncSplit(
  pool: Pool,
  accountId: string,
  subscriptionId: string,
  timezone: string,
  now: Date,
): Promise<EnsureResult> {
  const today = todayInTimeZone(now, timezone);
  const subscription = await loadOwnedSubscription(pool, accountId, subscriptionId);
  const split = await loadSplit(pool, accountId, subscriptionId);
  if (!split?.active) return { created: 0, moved: 0 };
  const plan = due(toBill(subscription), split, today, await loadCollections(pool, accountId, subscriptionId, split.id));
  if (!plan.move && !plan.create.length) return { created: 0, moved: 0 };
  return transaction(pool, async (db) => {
    const lockedBill = await loadOwnedSubscription(db, accountId, subscriptionId, true);
    const lockedSplit = await loadSplit(db, accountId, subscriptionId, true);
    if (!lockedSplit) return { created: 0, moved: 0 };
    return ensureCollections(db, accountId, lockedBill, lockedSplit, today, now);
  });
}

export type SplitPassSummary = { created: number; moved: number; overdue: number; failed: number };

/**
 * One pass over split bills: creates the periods that are due and tells owners about shares
 * still unpaid after the charge date. One bill that fails does not stop the others.
 */
export async function runSplitPass(pool: Pool, now: Date, accountId?: string): Promise<SplitPassSummary> {
  const summary: SplitPassSummary = { created: 0, moved: 0, overdue: 0, failed: 0 };
  const failed = (step: string, error: unknown) => {
    summary.failed += 1;
    // Only the kind of error: messages can carry values from the row.
    const code = (error as { code?: unknown })?.code;
    console.error(JSON.stringify({ event: "split_pass_failed", step, code: typeof code === "string" ? code : "unknown" }));
  };
  const { rows: splits } = await pool.query<{ accountId: string; subscriptionId: string; timezone: string }>(
    `SELECT s.account_id AS "accountId", s.subscription_id AS "subscriptionId", a.timezone
     FROM bill_splits s
     JOIN accounts a ON a.id = s.account_id
     JOIN subscriptions b ON b.account_id = s.account_id AND b.id = s.subscription_id
     WHERE s.ended_at IS NULL AND b.status = 'active' AND ($1::uuid IS NULL OR s.account_id = $1)
     ORDER BY s.account_id, s.id`,
    [accountId ?? null],
  );
  for (const split of splits) {
    try {
      const { created, moved } = await syncSplit(pool, split.accountId, split.subscriptionId, split.timezone, now);
      summary.created += created;
      summary.moved += moved;
    } catch (error) {
      failed("collections", error);
    }
  }

  const { rows: overdue } = await pool.query<{
    accountId: string;
    subscriptionId: string;
    collectionId: string;
    name: string;
    dueDate: string;
    unpaidCount: number;
  }>(
    `SELECT c.account_id AS "accountId", b.id AS "subscriptionId", c.id AS "collectionId", b.name,
            c.due_date::text AS "dueDate", count(*)::int AS "unpaidCount"
     FROM bill_collections c
     JOIN bill_collection_shares h ON h.account_id = c.account_id AND h.collection_id = c.id AND h.status = 'unpaid'
     JOIN bill_splits s ON s.account_id = c.account_id AND s.id = c.split_id
     JOIN subscriptions b ON b.account_id = s.account_id AND b.id = s.subscription_id
     JOIN accounts a ON a.id = c.account_id
     WHERE ($1::uuid IS NULL OR c.account_id = $1)
       AND c.due_date < ($2::timestamptz AT TIME ZONE a.timezone)::date
       AND NOT EXISTS (
         SELECT 1 FROM notifications n
         WHERE n.account_id = c.account_id AND n.dedupe_key = 'split-unpaid:' || c.id
       )
     GROUP BY c.id, b.id, b.name, c.account_id, c.due_date`,
    [accountId ?? null, now],
  );
  for (const item of overdue) {
    try {
      const locale = await accountLocale(pool, item.accountId);
      const inserted = await insertNotification(pool, item.accountId, {
        kind: "split_unpaid",
        title: locale === "th"
          ? `บิล ${item.name} มีเพื่อนค้างจ่าย ${item.unpaidCount} คน`
          : `${item.unpaidCount} unpaid ${item.unpaidCount === 1 ? "share" : "shares"} for ${item.name}`,
        body: locale === "th"
          ? `รอบบิลวันที่ ${formatLocaleDate(item.dueDate, "th")} เปิดบิลเพื่อส่ง QR ซ้ำหรือบันทึกว่าจ่าย`
          : `The charge was on ${item.dueDate}. Open the bill to send the QR again or mark a share as paid.`,
        subscriptionId: item.subscriptionId,
        dedupeKey: `split-unpaid:${item.collectionId}`,
      }, now);
      if (inserted) summary.overdue += 1;
    } catch (error) {
      failed("overdue", error);
    }
  }
  return summary;
}

/** The next period the job will create, for the owner to see. */
export function nextCollection(
  bill: Bill,
  split: SplitRow,
  collections: readonly StoredCollection[],
  today: string,
): { dueDate: string; createsOn: string } | null {
  if (!split.active || (bill.status ?? "active") !== "active") return null;
  const last = collections.at(-1)?.dueDate;
  const from = getNextDueDate(bill, today);
  if (!from) return null;
  // Far enough to include the charge after next of a bill that is billed every few years.
  const next = chargesThrough(bill, today, addDaysIso(from, 366 * 5)).find(
    (charge) => charge.dueDate >= split.startsOn && (!last || charge.dueDate > last),
  );
  return next ? { dueDate: next.dueDate, createsOn: addDaysIso(next.dueDate, -split.leadDays) } : null;
}
