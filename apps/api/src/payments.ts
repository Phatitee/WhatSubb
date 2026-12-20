import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Headers,
  HttpException,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import {
  advanceDueDate,
  getNextDueDate,
  isBillClosed,
  isValidBillingDate,
  isValidMinorAmount,
  maxVariableRecentAmounts,
  occurrenceAmountInMinorUnits,
} from "../../../lib/bills";
import { Identity } from "./identity";
import { syncSubscriptionReminders, todayInTimeZone } from "./reminders";
import { API_OPTIONS, type ApiOptions, fields, transaction } from "./shared";
import {
  hydrateSubscriptionRow,
  loadOwnedSubscription,
  subscriptionColumns,
  type SubscriptionRow,
} from "./tracker";

export interface PaymentRow {
  id: string;
  subscriptionId: string;
  scheduledDueDate: string | null;
  paidOn: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  createdAt: string;
}

type PaymentDbRow = {
  id: string;
  subscriptionId: string;
  scheduledDueDate: string | null;
  paidOn: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  createdAt: Date;
  previousNextBillingDate: string | null;
  previousNextBillingDateSource: string | null;
  previousInstallmentsPaid: number | null;
  previousVariableRecentAmounts: number[] | null;
};

const paymentSelect = `id,
  subscription_id AS "subscriptionId",
  scheduled_due_date::text AS "scheduledDueDate",
  paid_on::text AS "paidOn",
  amount_in_minor_units::float8 AS "amountInMinorUnits",
  currency,
  created_at AS "createdAt",
  previous_next_billing_date::text AS "previousNextBillingDate",
  previous_next_billing_date_source AS "previousNextBillingDateSource",
  previous_installments_paid AS "previousInstallmentsPaid",
  previous_variable_recent_amounts::float8[] AS "previousVariableRecentAmounts"`;

function toPublicPayment(row: PaymentDbRow): PaymentRow {
  return {
    id: row.id,
    subscriptionId: row.subscriptionId,
    scheduledDueDate: row.scheduledDueDate,
    paidOn: row.paidOn,
    amountInMinorUnits: row.amountInMinorUnits,
    currency: row.currency,
    createdAt: row.createdAt.toISOString(),
  };
}

function parseRequiredDate(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.startsWith("0000") ||
    !isValidBillingDate(value)
  ) {
    throw new BadRequestException(`Invalid ${label}`);
  }
  return value;
}

function parseOptionalDate(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  return parseRequiredDate(value, label);
}

function parseIdempotencyKey(header: string | undefined): string | null {
  if (header === undefined) return null;
  const trimmed = header.trim();
  if (!trimmed || trimmed.length > 128 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new BadRequestException("Invalid Idempotency-Key");
  }
  return trimmed;
}

async function undoSpecificLastPayment(
  db: PoolClient,
  accountId: string,
  subscriptionId: string,
  now: Date,
  ifMatch: string | undefined,
  expectedPaymentId?: string,
): Promise<{ undonePayment: PaymentRow; subscription: SubscriptionRow }> {
  const current = await loadOwnedSubscription(db, accountId, subscriptionId, true);
  if (ifMatch !== undefined && ifMatch !== '"' + current.version + '"') {
    throw new HttpException("Reload the current version", 412);
  }

  const latestRes = await db.query<PaymentDbRow>(
    `SELECT ${paymentSelect}
     FROM payments
     WHERE account_id = $1 AND subscription_id = $2
     ORDER BY created_at DESC, id DESC
     LIMIT 1
     FOR UPDATE`,
    [accountId, subscriptionId],
  );
  if (!latestRes.rowCount) {
    throw new NotFoundException("No payment to undo");
  }
  const latest = latestRes.rows[0];
  if (expectedPaymentId && latest.id !== expectedPaymentId) {
    // Check if the specified payment belongs to this bill at all
    const existsRes = await db.query(
      "SELECT 1 FROM payments WHERE account_id = $1 AND subscription_id = $2 AND id = $3",
      [accountId, subscriptionId, expectedPaymentId],
    );
    if (!existsRes.rowCount) throw new NotFoundException();
    throw new ConflictException("Only the most recent payment can be undone");
  }

  const restoredNextBillingDate = latest.previousNextBillingDate;
  const restoredNextBillingDateSource = latest.previousNextBillingDateSource;
  if (
    current.trialEndDate &&
    restoredNextBillingDate &&
    current.trialEndDate > restoredNextBillingDate
  ) {
    throw new ConflictException(
      "Cannot undo payment because trial end date is after previous due date",
    );
  }
  const restoredInstallmentsPaid =
    current.cycle === "installments"
      ? (latest.previousInstallmentsPaid ?? 0)
      : current.installmentsPaid;
  const restoredVariableRecentAmounts =
    current.cycle === "variable"
      ? latest.previousVariableRecentAmounts
      : current.variableRecentAmounts;

  await db.query(
    "DELETE FROM payments WHERE account_id = $1 AND subscription_id = $2 AND id = $3",
    [accountId, subscriptionId, latest.id],
  );

  const updatedRes = await db.query<SubscriptionRow>(
    `UPDATE subscriptions
     SET next_billing_date = $3,
         next_billing_date_source = $4,
         installments_paid = $5,
         variable_recent_amounts = $6,
         version = version + 1,
         updated_at = now()
     WHERE account_id = $1 AND id = $2
     RETURNING ${subscriptionColumns}`,
    [
      accountId,
      subscriptionId,
      restoredNextBillingDate,
      restoredNextBillingDateSource,
      restoredInstallmentsPaid,
      restoredVariableRecentAmounts,
    ],
  );

  await syncSubscriptionReminders(db, accountId, subscriptionId, now);
  const subscription = await hydrateSubscriptionRow(
    db,
    accountId,
    updatedRes.rows[0],
  );
  return { undonePayment: toPublicPayment(latest), subscription };
}

@Controller("subscriptions/:id/payments")
export class PaymentsController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(API_OPTIONS) private readonly options: ApiOptions,
  ) {}

  @Get()
  async list(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
  ): Promise<(PaymentRow & { evidence?: { ocr: number; gmail: number } })[]> {
    const account = await this.identity.account(req);
    // Verify ownership (404 if not owned by this account)
    await loadOwnedSubscription(this.options.pool, account.id, id);
    const { rows } = await this.options.pool.query<PaymentDbRow & { ocrCount: number; gmailCount: number }>(
      `SELECT ${paymentSelect},
              (SELECT count(*)::int FROM detection_sources d
                WHERE d.account_id = payments.account_id AND d.payment_id = payments.id AND d.source_kind = 'ocr') AS "ocrCount",
              (SELECT count(*)::int FROM detection_sources d
                WHERE d.account_id = payments.account_id AND d.payment_id = payments.id AND d.source_kind = 'gmail') AS "gmailCount"
       FROM payments
       WHERE account_id = $1 AND subscription_id = $2
       ORDER BY created_at DESC, id DESC`,
      [account.id, id],
    );
    // One record per actual payment; evidence lists every receipt and email that proves it.
    return rows.map((row) => ({
      ...toPublicPayment(row),
      ...(row.ocrCount || row.gmailCount ? { evidence: { ocr: row.ocrCount, gmail: row.gmailCount } } : {}),
    }));
  }

  @Post()
  async confirmPaid(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") ifMatch: string | undefined,
    @Headers("idempotency-key") rawIdempotencyKey: string | undefined,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    const body = fields(input, ["paidOn", "amountInMinorUnits", "dueDate"]);
    const paidOn = parseRequiredDate(body.paidOn, "paidOn");
    const requestedDueDate = parseOptionalDate(body.dueDate, "dueDate");
    const idempotencyKey = parseIdempotencyKey(rawIdempotencyKey);
    if (
      body.amountInMinorUnits !== undefined &&
      !isValidMinorAmount(body.amountInMinorUnits)
    ) {
      throw new BadRequestException("Invalid amountInMinorUnits");
    }

    const now = this.identity.now();
    const todayLocal = todayInTimeZone(now, account.timezone);

    const outcome = await transaction(this.options.pool, async (db) => {
      const current = await loadOwnedSubscription(db, account.id, id, true);

      const cycleBill = {
        amountInMinorUnits: current.amountInMinorUnits,
        cycle: current.cycle,
        nextBillingDate: current.nextBillingDate ?? "",
        billingAnchorDay: current.billingAnchorDay ?? undefined,
        trialEndDate: current.trialEndDate ?? undefined,
        cycleInterval: current.cycleInterval ?? undefined,
        installmentsTotal: current.installmentsTotal ?? undefined,
        installmentsPaid: current.installmentsPaid ?? undefined,
        variableRecentAmounts: current.variableRecentAmounts ?? undefined,
        customDates: current.customDates ?? undefined,
      };

      const derivedDueDate =
        current.cycle === "custom_dates"
          ? getNextDueDate(cycleBill, todayLocal)
          : current.nextBillingDate;

      const scheduledDueDate = requestedDueDate ?? derivedDueDate;

      // 1. Check idempotency by Idempotency-Key first
      if (idempotencyKey) {
        const existingByKey = await db.query<PaymentDbRow>(
          `SELECT ${paymentSelect}
           FROM payments
           WHERE account_id = $1 AND subscription_id = $2 AND idempotency_key = $3`,
          [account.id, id, idempotencyKey],
        );
        if (existingByKey.rowCount) {
          return {
            idempotent: true,
            payment: toPublicPayment(existingByKey.rows[0]),
            subscription: current,
          };
        }
      }

      // 2. Check idempotency per scheduled occurrence
      if (scheduledDueDate) {
        const existingByOccurrence = await db.query<PaymentDbRow>(
          `SELECT ${paymentSelect}
           FROM payments
           WHERE account_id = $1 AND subscription_id = $2 AND scheduled_due_date = $3`,
          [account.id, id, scheduledDueDate],
        );
        if (existingByOccurrence.rowCount) {
          return {
            idempotent: true,
            payment: toPublicPayment(existingByOccurrence.rows[0]),
            subscription: current,
          };
        }
      }

      // 3. Not an idempotent replay: enforce optional If-Match and business rules
      if (ifMatch !== undefined && ifMatch !== '"' + current.version + '"') {
        throw new HttpException("Reload the current version", 412);
      }

      if (isBillClosed(cycleBill)) {
        throw new ConflictException("Subscription is already closed");
      }

      if (
        requestedDueDate &&
        derivedDueDate &&
        requestedDueDate !== derivedDueDate
      ) {
        throw new ConflictException(
          "Requested dueDate does not match the current scheduled occurrence",
        );
      }

      const defaultAmount =
        current.cycle === "custom_dates" && scheduledDueDate
          ? occurrenceAmountInMinorUnits(cycleBill, scheduledDueDate)
          : current.amountInMinorUnits;
      const amountInMinorUnits =
        (body.amountInMinorUnits as number | undefined) ?? defaultAmount;

      // Advance due date from the SCHEDULED occurrence (not paidOn)
      let nextBillingDate: string | null = current.nextBillingDate;
      let nextBillingDateSource: string | null = current.nextBillingDateSource;
      let nextInstallmentsPaid = current.installmentsPaid;
      let nextVariableRecentAmounts = current.variableRecentAmounts;

      if (current.cycle === "installments") {
        nextInstallmentsPaid = (current.installmentsPaid ?? 0) + 1;
      }

      if (current.cycle === "variable") {
        const prev = current.variableRecentAmounts ?? [];
        nextVariableRecentAmounts = [...prev, amountInMinorUnits].slice(
          -maxVariableRecentAmounts,
        );
      }

      if (scheduledDueDate) {
        const advanced = advanceDueDate(cycleBill, scheduledDueDate);
        if (advanced) {
          nextBillingDate = advanced;
          nextBillingDateSource =
            current.nextBillingDateSource ?? "user-confirmed";
        } else {
          nextBillingDate = null;
          nextBillingDateSource = null;
        }
      } else if (
        current.cycle === "installments" &&
        current.installmentsTotal !== null &&
        (nextInstallmentsPaid ?? 0) >= current.installmentsTotal
      ) {
        nextBillingDate = null;
        nextBillingDateSource = null;
      }

      const insertedPayment = await db.query<PaymentDbRow>(
        `INSERT INTO payments (
           account_id, subscription_id, scheduled_due_date, paid_on,
           amount_in_minor_units, currency, idempotency_key,
           previous_next_billing_date, previous_next_billing_date_source,
           previous_installments_paid, previous_variable_recent_amounts
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING ${paymentSelect}`,
        [
          account.id,
          id,
          scheduledDueDate,
          paidOn,
          amountInMinorUnits,
          current.currency,
          idempotencyKey,
          current.nextBillingDate,
          current.nextBillingDateSource,
          current.installmentsPaid,
          current.variableRecentAmounts,
        ],
      );

      const updatedSub = await db.query<SubscriptionRow>(
        `UPDATE subscriptions
         SET next_billing_date = $3,
             next_billing_date_source = $4,
             installments_paid = $5,
             variable_recent_amounts = $6,
             version = version + 1,
             updated_at = now()
         WHERE account_id = $1 AND id = $2
         RETURNING ${subscriptionColumns}`,
        [
          account.id,
          id,
          nextBillingDate,
          nextBillingDateSource,
          nextInstallmentsPaid,
          nextVariableRecentAmounts,
        ],
      );

      await syncSubscriptionReminders(db, account.id, id, now);
      const hydrated = await hydrateSubscriptionRow(
        db,
        account.id,
        updatedSub.rows[0],
      );

      return {
        idempotent: false,
        payment: toPublicPayment(insertedPayment.rows[0]),
        subscription: hydrated,
      };
    });

    res.setHeader("ETag", '"' + outcome.subscription.version + '"');
    res.status(outcome.idempotent ? 200 : 201);
    return outcome;
  }

  @Post("undo")
  async undoLast(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    const now = this.identity.now();
    const result = await transaction(this.options.pool, (db) =>
      undoSpecificLastPayment(db, account.id, id, now, ifMatch),
    );
    res.setHeader("ETag", '"' + result.subscription.version + '"');
    res.status(200);
    return result;
  }

  @Delete(":paymentId")
  async undoById(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("paymentId", ParseUUIDPipe) paymentId: string,
    @Headers("if-match") ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    const now = this.identity.now();
    const result = await transaction(this.options.pool, (db) =>
      undoSpecificLastPayment(db, account.id, id, now, ifMatch, paymentId),
    );
    res.setHeader("ETag", '"' + result.subscription.version + '"');
    res.status(200);
    return result;
  }
}
