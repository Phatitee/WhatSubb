import { BadRequestException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import {
  addDaysIso,
  getNextDueAmountInMinorUnits,
  getNextDueDate,
  isBillClosed,
  nextCustomOccurrence,
  type BillingCycle,
  type CustomDueDate,
} from "../../../lib/cycles";
import { isLocale } from "../../../lib/i18n";
import { formatReminderEmail, formatSplitReminderEmail, type SendEmail } from "./mail";
import { transaction } from "./shared";

export const DEFAULT_REMINDER_OFFSETS = [3] as const;
export const MAX_REMINDER_OFFSETS = 10;
export const MAX_REMINDER_DAYS_BEFORE = 365;

export function validateReminderOffsets(raw: unknown): number[] {
  if (
    !Array.isArray(raw) ||
    raw.length < 1 ||
    raw.length > MAX_REMINDER_OFFSETS
  ) {
    throw new BadRequestException("Invalid reminderOffsets");
  }
  const seen = new Set<number>();
  for (const entry of raw) {
    if (
      typeof entry !== "number" ||
      !Number.isSafeInteger(entry) ||
      entry < 0 ||
      entry > MAX_REMINDER_DAYS_BEFORE ||
      seen.has(entry)
    ) {
      throw new BadRequestException("Invalid reminderOffsets");
    }
    seen.add(entry);
  }
  return Array.from(seen).sort((a, b) => b - a);
}

function zonedDateParts(date: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(date);
  const pick = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");
  const hour = pick("hour");
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    hour: hour === 24 ? 0 : hour,
    minute: pick("minute"),
    second: pick("second"),
  };
}

export function todayInTimeZone(now: Date, timeZone: string): string {
  const p = zonedDateParts(now, timeZone);
  return [
    String(p.year).padStart(4, "0"),
    String(p.month).padStart(2, "0"),
    String(p.day).padStart(2, "0"),
  ].join("-");
}

export function localDateTimeToUtc(
  isoDate: string,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  let utcMs = targetAsUtc;
  for (let pass = 0; pass < 2; pass++) {
    const local = zonedDateParts(new Date(utcMs), timeZone);
    const localAsUtc = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second,
      0,
    );
    const offsetMs = localAsUtc - utcMs;
    utcMs = targetAsUtc - offsetMs;
  }
  return new Date(utcMs);
}

export function reminderIdempotencyKey(
  accountId: string,
  subscriptionId: string,
  targetKind: "due_date" | "trial_end" | "split_unpaid",
  targetDate: string,
  daysBefore: number,
): string {
  return `${accountId}:${subscriptionId}:${targetKind}:${targetDate}:${daysBefore}`;
}

export async function loadReminderOffsetsMap(
  db: Pool | PoolClient,
  accountId: string,
  subscriptionIds: string[],
): Promise<Map<string, number[]>> {
  const map = new Map<string, number[]>();
  if (!subscriptionIds.length) return map;
  const { rows } = await db.query<{
    subscription_id: string;
    days_before: number;
  }>(
    `SELECT subscription_id, days_before
     FROM reminder_offsets
     WHERE account_id = $1 AND subscription_id = ANY($2::uuid[])
     ORDER BY days_before DESC`,
    [accountId, subscriptionIds],
  );
  for (const row of rows) {
    const list = map.get(row.subscription_id) ?? [];
    list.push(Number(row.days_before));
    map.set(row.subscription_id, list);
  }
  return map;
}

export async function replaceReminderOffsets(
  db: PoolClient,
  accountId: string,
  subscriptionId: string,
  offsets: readonly number[],
): Promise<void> {
  await db.query(
    "DELETE FROM reminder_offsets WHERE account_id = $1 AND subscription_id = $2",
    [accountId, subscriptionId],
  );
  for (const daysBefore of offsets) {
    await db.query(
      `INSERT INTO reminder_offsets (account_id, subscription_id, days_before)
       VALUES ($1, $2, $3)
       ON CONFLICT (account_id, subscription_id, days_before) DO NOTHING`,
      [accountId, subscriptionId, daysBefore],
    );
  }
}

async function loadCustomDatesForSub(
  db: Pool | PoolClient,
  accountId: string,
  subscriptionId: string,
): Promise<CustomDueDate[]> {
  const { rows } = await db.query<{
    month: number;
    day: number;
    amountInMinorUnits: number;
  }>(
    `SELECT due_month AS month, due_day AS day,
            amount_in_minor_units::float8 AS "amountInMinorUnits"
     FROM subscription_custom_dates
     WHERE account_id = $1 AND subscription_id = $2
     ORDER BY position, id`,
    [accountId, subscriptionId],
  );
  return rows;
}

export async function syncSubscriptionReminders(
  db: PoolClient,
  accountId: string,
  subscriptionId: string,
  now: Date,
  mode: "mutation" | "worker" = "mutation",
): Promise<void> {
  // Serialize reconciliation with changes to this bill and its reminder settings.
  await db.query(
    "SELECT id FROM subscriptions WHERE account_id = $1 AND id = $2 FOR NO KEY UPDATE",
    [accountId, subscriptionId],
  );
  const { rows } = await db.query<{
    timezone: string;
    account_reminders_enabled: boolean;
    reminder_send_hour: number;
    amount_in_minor_units: number;
    cycle: BillingCycle;
    next_billing_date: string | null;
    trial_end_date: string | null;
    cycle_interval: number | null;
    installments_total: number | null;
    installments_paid: number | null;
    variable_recent_amounts: number[] | null;
    sub_reminders_enabled: boolean;
    status: string;
  }>(
    `SELECT a.timezone,
            a.reminders_enabled AS account_reminders_enabled,
            a.reminder_send_hour,
            s.amount_in_minor_units::float8 AS amount_in_minor_units,
            s.cycle,
            s.next_billing_date::text AS next_billing_date,
            s.trial_end_date::text AS trial_end_date,
            s.cycle_interval,
            s.installments_total,
            s.installments_paid,
            s.variable_recent_amounts::float8[] AS variable_recent_amounts,
            s.reminders_enabled AS sub_reminders_enabled,
            s.status
     FROM subscriptions s
     JOIN accounts a ON a.id = s.account_id
     WHERE s.account_id = $1 AND s.id = $2`,
    [accountId, subscriptionId],
  );
  if (!rows.length) return;
  const row = rows[0];
  if (mode === "worker" && row.cycle !== "custom_dates") return;

  const desired: {
    targetKind: "due_date" | "trial_end";
    targetDate: string;
    daysBefore: number;
    scheduledFor: Date;
    idempotencyKey: string;
  }[] = [];

  // Only ACTIVE subscriptions get reminders; paused, cancelled and expired ones keep none.
  if (row.account_reminders_enabled && row.sub_reminders_enabled && row.status === "active") {
    const customDates =
      row.cycle === "custom_dates"
        ? await loadCustomDatesForSub(db, accountId, subscriptionId)
        : undefined;
    const cycleBill = {
      amountInMinorUnits: row.amount_in_minor_units,
      cycle: row.cycle,
      nextBillingDate: row.next_billing_date ?? "",
      trialEndDate: row.trial_end_date ?? undefined,
      cycleInterval: row.cycle_interval ?? undefined,
      installmentsTotal: row.installments_total ?? undefined,
      installmentsPaid: row.installments_paid ?? undefined,
      variableRecentAmounts: row.variable_recent_amounts ?? undefined,
      customDates,
    };

    if (!isBillClosed(cycleBill)) {
      const offsetMap = await loadReminderOffsetsMap(db, accountId, [
        subscriptionId,
      ]);
      const offsets = offsetMap.get(subscriptionId)?.length
        ? offsetMap.get(subscriptionId)!
        : [...DEFAULT_REMINDER_OFFSETS];

      const todayLocal = todayInTimeZone(now, row.timezone);
      const sendHour = Number(row.reminder_send_hour);
      const todaySend = localDateTimeToUtc(todayLocal, sendHour, 0, row.timezone);
      const firstSendDate =
        todaySend < now || (mode === "worker" && todaySend.getTime() === now.getTime())
          ? addDaysIso(todayLocal, 1)
          : todayLocal;
      const targets: { targetKind: "due_date" | "trial_end"; targetDate: string }[] =
        [];
      const nextDue = getNextDueDate(cycleBill, todayLocal);
      if (nextDue) {
        targets.push({ targetKind: "due_date", targetDate: nextDue });
      }
      if (row.trial_end_date && row.trial_end_date >= todayLocal) {
        targets.push({ targetKind: "trial_end", targetDate: row.trial_end_date });
      }

      for (const target of targets) {
        for (const daysBefore of offsets) {
          let targetDate = target.targetDate;
          if (customDates && target.targetKind === "due_date") {
            // Each lead time can reach a different custom charge. Start at the
            // first charge whose reminder can still be sent at the local hour.
            const earliest = addDaysIso(firstSendDate, daysBefore);
            const occurrence = nextCustomOccurrence(
              customDates,
              earliest > targetDate ? earliest : targetDate,
            );
            if (!occurrence) continue;
            targetDate = occurrence.date;
          }
          const sendDate = addDaysIso(targetDate, -daysBefore);
          const scheduledFor = localDateTimeToUtc(
            sendDate,
            sendHour,
            0,
            row.timezone,
          );
          if (scheduledFor.getTime() < now.getTime()) {
            continue;
          }
          desired.push({
            targetKind: target.targetKind,
            targetDate,
            daysBefore,
            scheduledFor,
            idempotencyKey: reminderIdempotencyKey(
              accountId,
              subscriptionId,
              target.targetKind,
              targetDate,
              daysBefore,
            ),
          });
        }
      }
    }
  }

  // A worker batch can leave other due offsets unclaimed. Let those jobs
  // reach dispatch validation rather than cancelling them during a refill.
  if (mode === "mutation") {
    await db.query(
      `UPDATE reminder_jobs
       SET status = 'cancelled', updated_at = $3
       WHERE account_id = $1 AND subscription_id = $2
         AND status = 'pending' AND target_kind <> 'split_unpaid'
         AND NOT (idempotency_key = ANY($4::text[]))`,
      [accountId, subscriptionId, now, desired.map((item) => item.idempotencyKey)],
    );
    await syncSplitReminders(db, accountId, subscriptionId, now);
  }

  for (const job of desired) {
    await db.query(
      `INSERT INTO reminder_jobs (
         account_id, subscription_id, target_kind, target_date,
         days_before, scheduled_for, idempotency_key, status, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8)
       ON CONFLICT (account_id, subscription_id, target_kind, target_date, days_before)
       DO UPDATE SET
         scheduled_for = EXCLUDED.scheduled_for,
         status = 'pending',
         updated_at = $8
       WHERE reminder_jobs.status IN ('pending', 'cancelled')`,
      [
        accountId,
        subscriptionId,
        job.targetKind,
        job.targetDate,
        job.daysBefore,
        job.scheduledFor,
        job.idempotencyKey,
        now,
      ],
    );
  }
}

type UnpaidPeriod = {
  dueDate: string;
  unpaidCount: number;
  outstanding: number;
  currency: "THB" | "USD";
};

/** Periods of a split bill that still have unpaid shares, in the currency being collected. */
async function unpaidPeriods(
  db: Pool | PoolClient,
  accountId: string,
  subscriptionId: string,
  dueDate: string | null = null,
): Promise<UnpaidPeriod[]> {
  const { rows } = await db.query<UnpaidPeriod>(
    `SELECT c.due_date::text AS "dueDate",
            count(*)::int AS "unpaidCount",
            sum(COALESCE(h.thb_amount_in_minor_units, h.amount_in_minor_units))::float8 AS outstanding,
            CASE WHEN c.thb_amount_in_minor_units IS NULL THEN c.currency ELSE 'THB' END AS currency
     FROM bill_splits s
     JOIN bill_collections c ON c.account_id = s.account_id AND c.split_id = s.id
     JOIN bill_collection_shares h ON h.account_id = c.account_id AND h.collection_id = c.id
     WHERE s.account_id = $1 AND s.subscription_id = $2 AND h.status = 'unpaid'
       AND ($3::date IS NULL OR c.due_date = $3::date)
     GROUP BY c.id`,
    [accountId, subscriptionId, dueDate],
  );
  return rows;
}

/**
 * Keeps one reminder per unpaid period, for the owner, on the day after the charge date. It
 * follows the same switches and send hour as the bill's other reminders.
 */
export async function syncSplitReminders(
  db: PoolClient,
  accountId: string,
  subscriptionId: string,
  now: Date,
): Promise<void> {
  const { rows } = await db.query<{ timezone: string; send_hour: number; enabled: boolean }>(
    `SELECT a.timezone, a.reminder_send_hour AS send_hour,
            a.reminders_enabled AND s.reminders_enabled AS enabled
     FROM subscriptions s JOIN accounts a ON a.id = s.account_id
     WHERE s.account_id = $1 AND s.id = $2`,
    [accountId, subscriptionId],
  );
  if (!rows.length) return;
  const { timezone, send_hour: sendHour, enabled } = rows[0];
  const periods = enabled ? await unpaidPeriods(db, accountId, subscriptionId) : [];
  await db.query(
    `UPDATE reminder_jobs SET status = 'cancelled', updated_at = $3
     WHERE account_id = $1 AND subscription_id = $2
       AND target_kind = 'split_unpaid' AND status = 'pending'
       AND NOT (target_date = ANY($4::date[]))`,
    [accountId, subscriptionId, now, periods.map((period) => period.dueDate)],
  );
  for (const { dueDate } of periods) {
    const scheduledFor = localDateTimeToUtc(addDaysIso(dueDate, 1), Number(sendHour), 0, timezone);
    if (scheduledFor.getTime() < now.getTime()) continue;
    await db.query(
      `INSERT INTO reminder_jobs (
         account_id, subscription_id, target_kind, target_date,
         days_before, scheduled_for, idempotency_key, status, updated_at
       ) VALUES ($1, $2, 'split_unpaid', $3, 0, $4, $5, 'pending', $6)
       ON CONFLICT (account_id, subscription_id, target_kind, target_date, days_before)
       DO UPDATE SET scheduled_for = EXCLUDED.scheduled_for, status = 'pending', updated_at = $6
       WHERE reminder_jobs.status IN ('pending', 'cancelled')`,
      [
        accountId, subscriptionId, dueDate, scheduledFor,
        reminderIdempotencyKey(accountId, subscriptionId, "split_unpaid", dueDate, 0), now,
      ],
    );
  }
}

export async function syncAccountReminders(
  db: PoolClient,
  accountId: string,
  now: Date,
): Promise<void> {
  const { rows } = await db.query<{ id: string }>(
    "SELECT id FROM subscriptions WHERE account_id = $1",
    [accountId],
  );
  for (const row of rows) {
    await syncSubscriptionReminders(db, accountId, row.id, now);
  }
}

export interface ProcessRemindersSummary {
  claimed: number;
  sent: number;
  cancelled: number;
  failed: number;
  unknown: number;
}

export async function processDueReminders(
  pool: Pool,
  sendEmail: SendEmail,
  origin: string,
  now: Date = new Date(),
  options: { batchSize?: number; leaseSeconds?: number } = {},
): Promise<ProcessRemindersSummary> {
  const batchSize = options.batchSize ?? 50;
  const leaseSeconds = options.leaseSeconds ?? 300;
  const leaseUntil = new Date(now.getTime() + leaseSeconds * 1000);

  // Ambiguous expired leases must not be blindly resent.
  const { rows: expiredCustomBills } = await pool.query<{
    account_id: string;
    subscription_id: string;
  }>(
    `WITH expired AS (
       UPDATE reminder_jobs
       SET status = 'unknown',
           lease_until = NULL,
           last_error = coalesce(last_error, 'dispatch_lease_expired'),
           updated_at = $1
       WHERE status = 'dispatching' AND lease_until <= $1
       RETURNING account_id, subscription_id
     )
     SELECT DISTINCT e.account_id, e.subscription_id
     FROM expired e
     JOIN subscriptions s ON s.account_id = e.account_id AND s.id = e.subscription_id
     WHERE s.cycle = 'custom_dates'`,
    [now],
  );
  for (const bill of expiredCustomBills) {
    await transaction(pool, (db) =>
      syncSubscriptionReminders(db, bill.account_id, bill.subscription_id, now, "worker"),
    );
  }

  const claimed = await transaction(pool, async (db) => {
    const { rows } = await db.query<{
      id: string;
      account_id: string;
      subscription_id: string;
      target_kind: "due_date" | "trial_end" | "split_unpaid";
      target_date: string;
      days_before: number;
      idempotency_key: string;
    }>(
      `WITH due AS (
         SELECT id
         FROM reminder_jobs
         WHERE status = 'pending' AND scheduled_for <= $1
         ORDER BY scheduled_for, id
         LIMIT $2
         FOR UPDATE SKIP LOCKED
       )
       UPDATE reminder_jobs j
       SET status = 'dispatching',
           lease_until = $3,
           attempts = j.attempts + 1,
           updated_at = $1
       FROM due
       WHERE j.id = due.id
       RETURNING j.id, j.account_id, j.subscription_id,
                 j.target_kind, j.target_date::text AS target_date,
                 j.days_before, j.idempotency_key`,
      [now, batchSize, leaseUntil],
    );
    return rows;
  });

  const summary: ProcessRemindersSummary = {
    claimed: claimed.length,
    sent: 0,
    cancelled: 0,
    failed: 0,
    unknown: 0,
  };

  for (const job of claimed) {
    const state = await pool.query<{
      email: string;
      timezone: string;
      locale: string | null;
      account_reminders_enabled: boolean;
      name: string;
      amount_in_minor_units: number;
      currency: "THB" | "USD";
      cycle: BillingCycle;
      next_billing_date: string | null;
      trial_end_date: string | null;
      cycle_interval: number | null;
      installments_total: number | null;
      installments_paid: number | null;
      variable_recent_amounts: number[] | null;
      sub_reminders_enabled: boolean;
      status: string;
    }>(
      `SELECT a.email,
              a.timezone,
              a.locale,
              a.reminders_enabled AS account_reminders_enabled,
              s.name,
              s.amount_in_minor_units::float8 AS amount_in_minor_units,
              s.currency,
              s.cycle,
              s.next_billing_date::text AS next_billing_date,
              s.trial_end_date::text AS trial_end_date,
              s.cycle_interval,
              s.installments_total,
              s.installments_paid,
              s.variable_recent_amounts::float8[] AS variable_recent_amounts,
              s.reminders_enabled AS sub_reminders_enabled,
              s.status
       FROM subscriptions s
       JOIN accounts a ON a.id = s.account_id
       WHERE s.account_id = $1 AND s.id = $2`,
      [job.account_id, job.subscription_id],
    );

    const row = state.rows[0];
    const finish = async (
      status: "sent" | "cancelled" | "failed" | "unknown",
      providerMessageId: string | null = null,
      error: string | null = null,
    ) => {
      const record = (db: Pool | PoolClient) =>
        db.query(
          `UPDATE reminder_jobs
           SET status = $2,
               sent_at = CASE WHEN $2 = 'sent' THEN $3::timestamptz ELSE NULL END,
               lease_until = NULL,
               provider_message_id = $4,
               last_error = $5,
               updated_at = $3
           WHERE id = $1 AND status = 'dispatching'`,
          [job.id, status, now, providerMessageId, error],
        );

      if (row?.cycle === "custom_dates") {
        // Commit the dispatch result and the next reminder together.
        await transaction(pool, async (db) => {
          await syncSubscriptionReminders(db, job.account_id, job.subscription_id, now, "worker");
          await record(db);
        });
      } else {
        await record(pool);
      }
      summary[status]++;
    };

    let stillValid = false;
    let amountInMinorUnits = 0;
    let unpaid: UnpaidPeriod | undefined;

    if (job.target_kind === "split_unpaid") {
      // A cancelled bill can still have friends who owe for a past charge, so its status is not
      // checked. Only the reminder switches and what is unpaid right now matter.
      if (row?.account_reminders_enabled && row.sub_reminders_enabled) {
        [unpaid] = await unpaidPeriods(pool, job.account_id, job.subscription_id, job.target_date);
      }
      stillValid = unpaid !== undefined;
    } else

    if (row && row.account_reminders_enabled && row.sub_reminders_enabled && row.status === "active") {
      const customDates =
        row.cycle === "custom_dates"
          ? await loadCustomDatesForSub(pool, job.account_id, job.subscription_id)
          : undefined;
      const cycleBill = {
        amountInMinorUnits: row.amount_in_minor_units,
        cycle: row.cycle,
        nextBillingDate: row.next_billing_date ?? "",
        trialEndDate: row.trial_end_date ?? undefined,
        cycleInterval: row.cycle_interval ?? undefined,
        installmentsTotal: row.installments_total ?? undefined,
        installmentsPaid: row.installments_paid ?? undefined,
        variableRecentAmounts: row.variable_recent_amounts ?? undefined,
        customDates,
      };
      if (!isBillClosed(cycleBill)) {
        const todayLocal = todayInTimeZone(now, row.timezone);
        if (job.target_kind === "due_date") {
          const currentDue = getNextDueDate(cycleBill, todayLocal);
          if (customDates) {
            const occurrence = nextCustomOccurrence(customDates, job.target_date);
            stillValid = currentDue !== null &&
              job.target_date >= currentDue &&
              job.target_date >= todayLocal &&
              occurrence?.date === job.target_date;
            amountInMinorUnits = occurrence?.amountInMinorUnits ?? 0;
          } else {
            stillValid = currentDue === job.target_date;
            amountInMinorUnits = getNextDueAmountInMinorUnits(cycleBill, todayLocal);
          }
        } else {
          stillValid = row.trial_end_date === job.target_date;
          amountInMinorUnits = row.amount_in_minor_units;
        }
      }
    }

    if (!stillValid || !row) {
      await finish("cancelled");
      continue;
    }

    let messageId: string | null;
    try {
      const accountLocale = isLocale(row.locale) ? row.locale : undefined;
      const result = await sendEmail(
        job.target_kind === "split_unpaid" && unpaid
          ? formatSplitReminderEmail({
              to: row.email,
              billName: row.name,
              dueDate: job.target_date,
              unpaidCount: unpaid.unpaidCount,
              outstandingInMinorUnits: unpaid.outstanding,
              currency: unpaid.currency,
              origin,
              idempotencyKey: job.idempotency_key,
              locale: accountLocale,
            })
          : formatReminderEmail({
              to: row.email,
              billName: row.name,
              dueDate: job.target_date,
              amountInMinorUnits,
              currency: row.currency,
              targetKind: job.target_kind === "trial_end" ? "trial_end" : "due_date",
              origin,
              idempotencyKey: job.idempotency_key,
              locale: accountLocale,
            }),
      );
      messageId = result?.messageId ?? null;
    } catch (error) {
      const errName = error instanceof Error ? error.name : "";
      const errMsg = (error instanceof Error ? error.message : String(error)).slice(
        0,
        300,
      );
      const isAmbiguousTimeout =
        errName === "TimeoutError" ||
        errName === "AbortError" ||
        /timeout|aborted|ECONNRESET/i.test(errMsg);
      await finish(isAmbiguousTimeout ? "unknown" : "failed", null, errMsg);
      continue;
    }
    await finish("sent", messageId);
  }

  return summary;
}
