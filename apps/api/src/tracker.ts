import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { Pool, PoolClient } from "pg";
import {
  DEFAULT_BILL_CATEGORY,
  customDatesTotalInMinorUnits,
  isBillCategory,
  isBillingCycle,
  isValidBillingDate,
  isValidCustomDueDate,
  isValidLogoRef,
  isValidMinorAmount,
  maxCustomDueDates,
  maxCycleInterval,
  maxInstallmentsTotal,
  maxVariableRecentAmounts,
  type BillCategory,
  type BillingCycle,
  type CustomDueDate,
} from "../../../lib/bills";
import { isSubscriptionStatus, maskAccount, type SubscriptionStatus } from "../../../lib/discovery";
import { HOME_SPACE } from "../../../lib/spaces";
import { isUuid, isVehicleRenewalType, type VehicleRenewalType } from "../../../lib/vehicles";
import { recordDeletionAudit } from "./audit";
import { hashAccountKey, linkCandidatesToNewSubscription } from "./discovery/discovery-core";
import { Identity } from "./identity";
import {
  DEFAULT_REMINDER_OFFSETS,
  loadReminderOffsetsMap,
  replaceReminderOffsets,
  syncSubscriptionReminders,
  validateReminderOffsets,
} from "./reminders";
import { assertLinkablePaymentMethod } from "./payment-methods";
import { API_OPTIONS, type ApiOptions, fields, transaction } from "./shared";
import { assertLinkableSpace } from "./spaces";
import { assertLinkableVehicle } from "./vehicles";

export const subscriptionColumns = `id, name, amount_in_minor_units::float8 AS "amountInMinorUnits", currency, cycle,
  category, logo, reminders_enabled AS "remindersEnabled",
  next_billing_date::text AS "nextBillingDate", next_billing_date_source AS "nextBillingDateSource",
  billing_anchor_day AS "billingAnchorDay",
  trial_end_date::text AS "trialEndDate",
  cycle_interval AS "cycleInterval",
  installments_total AS "installmentsTotal",
  installments_paid AS "installmentsPaid",
  variable_recent_amounts::float8[] AS "variableRecentAmounts",
  status, billing_account AS "billingAccount",
  vehicle_id AS "vehicleId", vehicle_renewal_type AS "vehicleRenewalType",
  COALESCE(built_in_space, space_id::text) AS space,
  payment_method_id AS "paymentMethodId",
  version`;

const keys = [
  "name",
  "amountInMinorUnits",
  "currency",
  "cycle",
  "category",
  "logo",
  "remindersEnabled",
  "reminderOffsets",
  "nextBillingDate",
  "nextBillingDateSource",
  "trialEndDate",
  "cycleInterval",
  "installmentsTotal",
  "installmentsPaid",
  "variableRecentAmounts",
  "customDates",
  "status",
  "billingAccount",
  "vehicleId",
  "vehicleRenewalType",
  "space",
  "paymentMethodId",
] as const;

const createKeys = [...keys, "linkCandidateIds"] as const;

const cycleSpecificKeys = [
  "cycleInterval",
  "installmentsTotal",
  "installmentsPaid",
  "variableRecentAmounts",
  "customDates",
] as const;

/** Home is a fixed value and the user's own spaces are rows, so each has its own column. */
function spaceColumnsFor(space: string | null): { spaceId: string | null; builtIn: string | null } {
  return space === HOME_SPACE ? { spaceId: null, builtIn: HOME_SPACE } : { spaceId: space, builtIn: null };
}

export type SubscriptionRow = {
  id: string;
  name: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  cycle: BillingCycle;
  category: BillCategory;
  logo: string | null;
  remindersEnabled: boolean;
  reminderOffsets?: number[];
  nextBillingDate: string | null;
  nextBillingDateSource: string | null;
  billingAnchorDay: number | null;
  trialEndDate: string | null;
  cycleInterval: number | null;
  installmentsTotal: number | null;
  installmentsPaid: number | null;
  variableRecentAmounts: number[] | null;
  customDates?: CustomDueDate[] | null;
  status: SubscriptionStatus;
  billingAccount: string | null;
  vehicleId: string | null;
  vehicleRenewalType: VehicleRenewalType | null;
  /** "home", the id of one of the user's spaces, or null. */
  space: string | null;
  paymentMethodId: string | null;
  version: number;
};

type ValidatedSubscription = {
  name: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  cycle: BillingCycle;
  category: BillCategory;
  logo: string | null;
  remindersEnabled: boolean;
  reminderOffsets: number[];
  nextBillingDate: string | null;
  nextBillingDateSource: string | null;
  billingAnchorDay: number | null;
  trialEndDate: string | null;
  cycleInterval: number | null;
  installmentsTotal: number | null;
  installmentsPaid: number | null;
  variableRecentAmounts: number[] | null;
  customDates: CustomDueDate[] | null;
  status: SubscriptionStatus;
  billingAccount: string | null;
  accountKey: string | null;
  vehicleId: string | null;
  vehicleRenewalType: VehicleRenewalType | null;
  /** "home", the id of one of the user's spaces, or null. */
  space: string | null;
  paymentMethodId: string | null;
};

function date(value: unknown) {
  if (value == null) return null;
  if (
    typeof value !== "string" ||
    !value ||
    value.startsWith("0000") ||
    !isValidBillingDate(value)
  )
    throw new BadRequestException("Invalid date");
  return value;
}

function rejectIfPresent(value: unknown, message: string) {
  if (value !== undefined && value !== null) {
    throw new BadRequestException(message);
  }
}

export function resolveBillingAnchorDay(
  billing: string | null,
  cycle: BillingCycle,
  current?: SubscriptionRow,
): number | null {
  if (!billing) return null;
  if (current?.nextBillingDate === billing && current.cycle === cycle) {
    return current.billingAnchorDay ?? Number(billing.slice(8, 10));
  }
  return Number(billing.slice(8, 10));
}

function validate(
  item: Record<string, unknown>,
  current?: SubscriptionRow,
): ValidatedSubscription {
  const { name, currency, cycle } = item;
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.trim().length > 120 ||
    name.includes("\0")
  )
    throw new BadRequestException("Invalid name");
  if (currency !== "THB" && currency !== "USD")
    throw new BadRequestException("Invalid currency");
  if (!isBillingCycle(cycle))
    throw new BadRequestException("Invalid cycle");

  const rawCategory = item.category ?? DEFAULT_BILL_CATEGORY;
  if (!isBillCategory(rawCategory))
    throw new BadRequestException("Invalid category");
  const category = rawCategory;

  let logo: string | null = null;
  if (item.logo !== undefined && item.logo !== null) {
    if (!isValidLogoRef(item.logo)) {
      throw new BadRequestException("Invalid logo");
    }
    logo = item.logo;
  }

  const rawRemindersEnabled = item.remindersEnabled ?? true;
  if (typeof rawRemindersEnabled !== "boolean") {
    throw new BadRequestException("Invalid remindersEnabled");
  }
  const remindersEnabled = rawRemindersEnabled;

  const reminderOffsets =
    item.reminderOffsets !== undefined
      ? validateReminderOffsets(item.reminderOffsets)
      : (current?.reminderOffsets ?? [...DEFAULT_REMINDER_OFFSETS]);

  const billing = date(item.nextBillingDate);
  const source = item.nextBillingDateSource ?? null;
  if (
    billing
      ? source !== "estimated" && source !== "user-confirmed"
      : source !== null
  )
    throw new BadRequestException("Invalid billing date source");
  const billingAnchorDay = resolveBillingAnchorDay(billing, cycle, current);

  const trialEnd = date(item.trialEndDate);
  const datesChanged =
    !current ||
    billing !== current.nextBillingDate ||
    trialEnd !== current.trialEndDate;
  if (datesChanged && trialEnd && billing && trialEnd > billing)
    throw new BadRequestException("Trial end date cannot be after next billing date");

  let amountInMinorUnits: number;
  let cycleInterval: number | null = null;
  let installmentsTotal: number | null = null;
  let installmentsPaid: number | null = null;
  let variableRecentAmounts: number[] | null = null;
  let customDates: CustomDueDate[] | null = null;

  switch (cycle) {
    case "monthly":
    case "annual":
    case "weekly":
    case "one_time":
      rejectIfPresent(item.cycleInterval, "Invalid cycleInterval");
      rejectIfPresent(item.installmentsTotal, "Invalid installmentsTotal");
      rejectIfPresent(item.installmentsPaid, "Invalid installmentsPaid");
      rejectIfPresent(item.variableRecentAmounts, "Invalid variableRecentAmounts");
      rejectIfPresent(item.customDates, "Invalid customDates");
      if (!isValidMinorAmount(item.amountInMinorUnits))
        throw new BadRequestException("Invalid amount");
      amountInMinorUnits = item.amountInMinorUnits;
      break;

    case "every_n_months":
    case "every_n_years":
      rejectIfPresent(item.installmentsTotal, "Invalid installmentsTotal");
      rejectIfPresent(item.installmentsPaid, "Invalid installmentsPaid");
      rejectIfPresent(item.variableRecentAmounts, "Invalid variableRecentAmounts");
      rejectIfPresent(item.customDates, "Invalid customDates");
      if (
        typeof item.cycleInterval !== "number" ||
        !Number.isSafeInteger(item.cycleInterval) ||
        item.cycleInterval < 2 ||
        item.cycleInterval > maxCycleInterval
      )
        throw new BadRequestException("Invalid cycleInterval");
      if (!isValidMinorAmount(item.amountInMinorUnits))
        throw new BadRequestException("Invalid amount");
      cycleInterval = item.cycleInterval;
      amountInMinorUnits = item.amountInMinorUnits;
      break;

    case "installments": {
      rejectIfPresent(item.cycleInterval, "Invalid cycleInterval");
      rejectIfPresent(item.variableRecentAmounts, "Invalid variableRecentAmounts");
      rejectIfPresent(item.customDates, "Invalid customDates");
      if (
        typeof item.installmentsTotal !== "number" ||
        !Number.isSafeInteger(item.installmentsTotal) ||
        item.installmentsTotal < 2 ||
        item.installmentsTotal > maxInstallmentsTotal
      )
        throw new BadRequestException("Invalid installmentsTotal");
      const paid = item.installmentsPaid ?? 0;
      if (
        typeof paid !== "number" ||
        !Number.isSafeInteger(paid) ||
        paid < 0 ||
        paid > item.installmentsTotal
      )
        throw new BadRequestException("Invalid installmentsPaid");
      if (!isValidMinorAmount(item.amountInMinorUnits))
        throw new BadRequestException("Invalid amount");
      installmentsTotal = item.installmentsTotal;
      installmentsPaid = paid;
      amountInMinorUnits = item.amountInMinorUnits;
      break;
    }

    case "variable": {
      rejectIfPresent(item.cycleInterval, "Invalid cycleInterval");
      rejectIfPresent(item.installmentsTotal, "Invalid installmentsTotal");
      rejectIfPresent(item.installmentsPaid, "Invalid installmentsPaid");
      rejectIfPresent(item.customDates, "Invalid customDates");
      if (item.variableRecentAmounts !== undefined && item.variableRecentAmounts !== null) {
        if (
          !Array.isArray(item.variableRecentAmounts) ||
          item.variableRecentAmounts.length > maxVariableRecentAmounts ||
          !item.variableRecentAmounts.every(isValidMinorAmount)
        )
          throw new BadRequestException("Invalid variableRecentAmounts");
        variableRecentAmounts =
          item.variableRecentAmounts.length > 0 ? item.variableRecentAmounts : null;
      }
      if (!isValidMinorAmount(item.amountInMinorUnits))
        throw new BadRequestException("Invalid amount");
      amountInMinorUnits = item.amountInMinorUnits;
      break;
    }

    case "custom_dates": {
      rejectIfPresent(item.cycleInterval, "Invalid cycleInterval");
      rejectIfPresent(item.installmentsTotal, "Invalid installmentsTotal");
      rejectIfPresent(item.installmentsPaid, "Invalid installmentsPaid");
      rejectIfPresent(item.variableRecentAmounts, "Invalid variableRecentAmounts");
      if (
        !Array.isArray(item.customDates) ||
        item.customDates.length < 1 ||
        item.customDates.length > maxCustomDueDates
      )
        throw new BadRequestException("Invalid customDates");
      const parsedDates: CustomDueDate[] = item.customDates.map((entry) => {
        const clean = fields(entry, ["month", "day", "amountInMinorUnits"]);
        if (!isValidCustomDueDate(clean as Partial<CustomDueDate>))
          throw new BadRequestException("Invalid customDates");
        return {
          month: clean.month as number,
          day: clean.day as number,
          amountInMinorUnits: clean.amountInMinorUnits as number,
        };
      });
      const total = customDatesTotalInMinorUnits(parsedDates);
      if (!isValidMinorAmount(total))
        throw new BadRequestException("Invalid amount");
      if (
        item.amountInMinorUnits !== undefined &&
        item.amountInMinorUnits !== total
      )
        throw new BadRequestException("Invalid amount");
      customDates = parsedDates;
      amountInMinorUnits = total;
      break;
    }
  }

  const rawStatus = item.status ?? "active";
  if (!isSubscriptionStatus(rawStatus)) throw new BadRequestException("Invalid status");

  // A typed billing account is stored masked; only a one-way key is kept for matching.
  let billingAccount: string | null = current?.billingAccount ?? null;
  let accountKey: string | null = null;
  if (item.billingAccount !== undefined && item.billingAccount !== current?.billingAccount) {
    if (item.billingAccount === null || item.billingAccount === "") {
      billingAccount = null;
      accountKey = "";
    } else if (typeof item.billingAccount !== "string" || item.billingAccount.trim().length > 120) {
      throw new BadRequestException("Invalid billingAccount");
    } else {
      billingAccount = maskAccount(item.billingAccount);
      accountKey = hashAccountKey(item.billingAccount);
    }
  }

  // A bill may point at one vehicle; ownership is checked against the database by the caller.
  const vehicleId = item.vehicleId ?? null;
  if (vehicleId !== null && !isUuid(vehicleId)) throw new BadRequestException("Invalid vehicle");
  const vehicleRenewalType = item.vehicleRenewalType ?? null;
  if (vehicleRenewalType !== null && !isVehicleRenewalType(vehicleRenewalType))
    throw new BadRequestException("Invalid vehicleRenewalType");
  if (vehicleRenewalType !== null && vehicleId === null)
    throw new BadRequestException("A renewal type needs a vehicle");
  // Or in Home, or in one of the user's spaces, but only in one place at a time.
  const space = item.space ?? null;
  if (space !== null && space !== HOME_SPACE && !isUuid(space)) throw new BadRequestException("Invalid space");
  if (space !== null && vehicleId !== null)
    throw new BadRequestException("A bill can belong to a vehicle or a space, not both");
  const paymentMethodId = item.paymentMethodId ?? null;
  if (paymentMethodId !== null && !isUuid(paymentMethodId))
    throw new BadRequestException("Invalid payment method");

  return {
    status: rawStatus,
    billingAccount,
    accountKey,
    vehicleId,
    vehicleRenewalType,
    space,
    paymentMethodId,
    name: name.trim(),
    amountInMinorUnits,
    currency,
    cycle,
    category,
    logo,
    remindersEnabled,
    reminderOffsets,
    nextBillingDate: billing,
    nextBillingDateSource: source as string | null,
    billingAnchorDay,
    trialEndDate: trialEnd,
    cycleInterval,
    installmentsTotal,
    installmentsPaid,
    variableRecentAmounts,
    customDates,
  };
}

async function attachRelated(
  db: Pool | PoolClient,
  account: string,
  rows: SubscriptionRow[],
): Promise<SubscriptionRow[]> {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const customIds = rows
    .filter((row) => row.cycle === "custom_dates")
    .map((row) => row.id);
  const bySubscription = new Map<string, CustomDueDate[]>();
  if (customIds.length) {
    const { rows: dateRows } = await db.query<{
      subscriptionId: string;
      month: number;
      day: number;
      amountInMinorUnits: number;
    }>(
      `SELECT subscription_id AS "subscriptionId", due_month AS month, due_day AS day,
        amount_in_minor_units::float8 AS "amountInMinorUnits"
       FROM subscription_custom_dates
       WHERE account_id=$1 AND subscription_id = ANY($2::uuid[])
       ORDER BY position, id`,
      [account, customIds],
    );
    for (const entry of dateRows) {
      const list = bySubscription.get(entry.subscriptionId) ?? [];
      list.push({
        month: entry.month,
        day: entry.day,
        amountInMinorUnits: entry.amountInMinorUnits,
      });
      bySubscription.set(entry.subscriptionId, list);
    }
  }
  const offsetsMap = await loadReminderOffsetsMap(db, account, ids);
  return rows.map((row) => ({
    ...row,
    reminderOffsets: offsetsMap.get(row.id)?.length
      ? offsetsMap.get(row.id)!
      : [...DEFAULT_REMINDER_OFFSETS],
    customDates:
      row.cycle === "custom_dates" ? (bySubscription.get(row.id) ?? []) : null,
  }));
}

/** Every bill of the account, oldest first, with custom dates and reminder offsets. */
export async function listOwnedSubscriptions(db: Pool | PoolClient, account: string): Promise<SubscriptionRow[]> {
  const { rows } = await db.query<SubscriptionRow>(
    `SELECT ${subscriptionColumns} FROM subscriptions WHERE account_id=$1 ORDER BY created_at,id`,
    [account],
  );
  return attachRelated(db, account, rows);
}

export async function hydrateSubscriptionRow(
  db: Pool | PoolClient,
  account: string,
  row: SubscriptionRow,
): Promise<SubscriptionRow> {
  const [hydrated] = await attachRelated(db, account, [row]);
  return hydrated;
}

async function replaceCustomDates(
  db: PoolClient,
  account: string,
  subscriptionId: string,
  customDates: CustomDueDate[] | null,
) {
  await db.query(
    "DELETE FROM subscription_custom_dates WHERE account_id=$1 AND subscription_id=$2",
    [account, subscriptionId],
  );
  if (!customDates?.length) return;
  for (let position = 0; position < customDates.length; position++) {
    const entry = customDates[position];
    await db.query(
      `INSERT INTO subscription_custom_dates
        (account_id, subscription_id, due_month, due_day, amount_in_minor_units, position)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [account, subscriptionId, entry.month, entry.day, entry.amountInMinorUnits, position],
    );
  }
}

export async function loadOwnedSubscription(
  db: Pool | PoolClient,
  account: string,
  id: string,
  locked = false,
): Promise<SubscriptionRow> {
  const result = await db.query<SubscriptionRow>(
    `SELECT ${subscriptionColumns} FROM subscriptions WHERE account_id=$1 AND id=$2 ${locked ? "FOR UPDATE" : ""}`,
    [account, id],
  );
  if (!result.rowCount) throw new NotFoundException();
  return hydrateSubscriptionRow(db, account, result.rows[0]);
}

function matchVersion(header: string | undefined, version: number) {
  if (!header) throw new HttpException("If-Match required", 428);
  if (header !== '"' + version + '"')
    throw new HttpException("Reload the current version", 412);
}

function parseCandidateIds(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (
    !Array.isArray(raw) ||
    raw.length > 20 ||
    !raw.every((id) => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
  ) {
    throw new BadRequestException("Invalid linkCandidateIds");
  }
  return [...new Set(raw as string[])];
}

function representation(res: Response, row: SubscriptionRow) {
  res.setHeader("ETag", '"' + row.version + '"');
  return row;
}

@Controller("subscriptions")
export class TrackerController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(API_OPTIONS) private readonly options: ApiOptions,
  ) {}

  @Get()
  async list(
    @Req() req: Request,
    @Query("category") categoryFilter: string | undefined,
  ) {
    const account = await this.identity.account(req);
    if (categoryFilter !== undefined && categoryFilter !== "") {
      if (!isBillCategory(categoryFilter)) {
        throw new BadRequestException("Invalid category");
      }
      const { rows } = await this.options.pool.query<SubscriptionRow>(
        `SELECT ${subscriptionColumns}
         FROM subscriptions
         WHERE account_id=$1 AND category=$2
         ORDER BY created_at,id`,
        [account.id, categoryFilter],
      );
      return attachRelated(this.options.pool, account.id, rows);
    }
    return listOwnedSubscriptions(this.options.pool, account.id);
  }

  @Post()
  async create(
    @Req() req: Request,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    const body = fields(input, createKeys);
    const linkCandidateIds = parseCandidateIds(body.linkCandidateIds);
    delete body.linkCandidateIds;
    const data = validate(body);
    const now = this.identity.now();
    const created = await transaction(this.options.pool, async (db) => {
      if (data.vehicleId) await assertLinkableVehicle(db, account.id, data.vehicleId);
      const place = spaceColumnsFor(data.space);
      if (place.spaceId) await assertLinkableSpace(db, account.id, place.spaceId);
      if (data.paymentMethodId) await assertLinkablePaymentMethod(db, account.id, data.paymentMethodId);
      const result = await db.query<SubscriptionRow>(
        `INSERT INTO subscriptions(
          account_id,name,amount_in_minor_units,currency,cycle,
          category,logo,reminders_enabled,
          next_billing_date,next_billing_date_source,trial_end_date,
          cycle_interval,installments_total,installments_paid,variable_recent_amounts,
          billing_anchor_day,status,billing_account,account_key,
          vehicle_id,vehicle_renewal_type,space_id,built_in_space,payment_method_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING ${subscriptionColumns}`,
        [
          account.id,
          data.name,
          data.amountInMinorUnits,
          data.currency,
          data.cycle,
          data.category,
          data.logo,
          data.remindersEnabled,
          data.nextBillingDate,
          data.nextBillingDateSource,
          data.trialEndDate,
          data.cycleInterval,
          data.installmentsTotal,
          data.installmentsPaid,
          data.variableRecentAmounts,
          data.billingAnchorDay,
          data.status,
          data.billingAccount,
          data.accountKey ?? "",
          data.vehicleId,
          data.vehicleRenewalType,
          place.spaceId,
          place.builtIn,
          data.paymentMethodId,
        ],
      );
      const row = result.rows[0];
      if (data.customDates) {
        await replaceCustomDates(db, account.id, row.id, data.customDates);
      }
      await replaceReminderOffsets(db, account.id, row.id, data.reminderOffsets);
      await syncSubscriptionReminders(db, account.id, row.id, now);
      // Saving by hand can resolve matching Pending Review items in the same step.
      const linkedCandidateIds = linkCandidateIds.length
        ? await linkCandidatesToNewSubscription(db, account.id, row.id, linkCandidateIds, now)
        : [];
      const fresh = linkedCandidateIds.length
        ? (await db.query<SubscriptionRow>(
            `SELECT ${subscriptionColumns} FROM subscriptions WHERE account_id=$1 AND id=$2`,
            [account.id, row.id],
          )).rows[0]
        : row;
      return {
        ...fresh,
        ...(linkedCandidateIds.length ? { linkedCandidateIds } : {}),
        reminderOffsets: data.reminderOffsets,
        customDates: data.customDates,
      };
    });
    return representation(res, created);
  }

  @Get(":id")
  async get(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    return representation(
      res,
      await loadOwnedSubscription(this.options.pool, account.id, id),
    );
  }

  @Patch(":id")
  async edit(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") version: string | undefined,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    const now = this.identity.now();
    const result = await transaction(this.options.pool, async (db) => {
      const current = await loadOwnedSubscription(db, account.id, id, true);
      matchVersion(version, current.version);
      const patch = fields(input, keys);
      if (!Object.keys(patch).length)
        throw new BadRequestException("Empty patch");

      const merged: Record<string, unknown> = { ...current };
      if (patch.cycle !== undefined && patch.cycle !== current.cycle) {
        for (const key of cycleSpecificKeys) {
          merged[key] = null;
        }
      }
      Object.assign(merged, patch);
      // Unlinking the vehicle also clears its renewal type.
      if (patch.vehicleId === null && patch.vehicleRenewalType === undefined) {
        merged.vehicleRenewalType = null;
      }
      if (
        merged.cycle === "custom_dates" &&
        patch.customDates !== undefined &&
        patch.amountInMinorUnits === undefined
      ) {
        delete merged.amountInMinorUnits;
      }

      const data = validate(merged, current);
      if (data.vehicleId) await assertLinkableVehicle(db, account.id, data.vehicleId, current.vehicleId);
      const place = spaceColumnsFor(data.space);
      if (place.spaceId) await assertLinkableSpace(db, account.id, place.spaceId);
      if (data.paymentMethodId) await assertLinkablePaymentMethod(db, account.id, data.paymentMethodId);
      const updated = (
        await db.query<SubscriptionRow>(
          `UPDATE subscriptions
           SET name=$3,amount_in_minor_units=$4,currency=$5,cycle=$6,
               category=$7,logo=$8,reminders_enabled=$9,
               next_billing_date=$10,next_billing_date_source=$11,trial_end_date=$12,
               cycle_interval=$13,installments_total=$14,installments_paid=$15,
               variable_recent_amounts=$16,billing_anchor_day=$17,
               status=$18,billing_account=$19,account_key=COALESCE($20, account_key),
               vehicle_id=$21,vehicle_renewal_type=$22,
               space_id=$23,built_in_space=$24,payment_method_id=$25,
               version=version+1,updated_at=now()
           WHERE account_id=$1 AND id=$2 RETURNING ${subscriptionColumns}`,
          [
            account.id,
            id,
            data.name,
            data.amountInMinorUnits,
            data.currency,
            data.cycle,
            data.category,
            data.logo,
            data.remindersEnabled,
            data.nextBillingDate,
            data.nextBillingDateSource,
            data.trialEndDate,
            data.cycleInterval,
            data.installmentsTotal,
            data.installmentsPaid,
            data.variableRecentAmounts,
            data.billingAnchorDay,
            data.status,
            data.billingAccount,
            data.accountKey,
            data.vehicleId,
            data.vehicleRenewalType,
            place.spaceId,
            place.builtIn,
            data.paymentMethodId,
          ],
        )
      ).rows[0];
      await replaceCustomDates(db, account.id, id, data.customDates);
      if (patch.reminderOffsets !== undefined) {
        await replaceReminderOffsets(db, account.id, id, data.reminderOffsets);
      }
      await syncSubscriptionReminders(db, account.id, id, now);
      return {
        ...updated,
        reminderOffsets: data.reminderOffsets,
        customDates: data.customDates,
      };
    });
    return representation(res, result);
  }

  @Delete(":id")
  @HttpCode(204)
  async remove(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") version: string | undefined,
  ) {
    const account = await this.identity.account(req);
    const now = this.identity.now();
    await transaction(this.options.pool, async (db) => {
      const current = await loadOwnedSubscription(db, account.id, id, true);
      matchVersion(version, current.version);
      await db.query(
        "DELETE FROM subscriptions WHERE account_id=$1 AND id=$2",
        [account.id, id],
      );
      await recordDeletionAudit(db, {
        scope: "subscription",
        accountId: account.id,
        resourceId: id,
        itemsDeleted: 1,
        now,
        logger: this.options.auditLogger,
      });
    });
  }
}
