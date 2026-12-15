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
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { Pool, PoolClient } from "pg";
import { maxBillAmount, isValidBillingDate } from "../../../lib/bills";
import { Identity } from "./identity";
import { API_OPTIONS, type ApiOptions, fields, transaction } from "./shared";

const columns = `id, name, amount_in_minor_units::float8 AS "amountInMinorUnits", currency, cycle,
  next_billing_date::text AS "nextBillingDate", next_billing_date_source AS "nextBillingDateSource",
  trial_end_date::text AS "trialEndDate", version`;
const keys = [
  "name",
  "amountInMinorUnits",
  "currency",
  "cycle",
  "nextBillingDate",
  "nextBillingDateSource",
  "trialEndDate",
];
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
function values(item: Record<string, unknown>) {
  const { name, amountInMinorUnits, currency, cycle } = item;
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.trim().length > 120 ||
    name.includes("\0")
  )
    throw new BadRequestException("Invalid name");
  if (
    typeof amountInMinorUnits !== "number" ||
    !Number.isSafeInteger(amountInMinorUnits) ||
    amountInMinorUnits < 1 ||
    amountInMinorUnits > maxBillAmount * 100
  )
    throw new BadRequestException("Invalid amount");
  if (currency !== "THB" && currency !== "USD")
    throw new BadRequestException("Invalid currency");
  if (cycle !== "monthly" && cycle !== "annual")
    throw new BadRequestException("Invalid cycle");
  const billing = date(item.nextBillingDate);
  const source = item.nextBillingDateSource ?? null;
  if (
    billing
      ? source !== "estimated" && source !== "user-confirmed"
      : source !== null
  )
    throw new BadRequestException("Invalid billing date source");
  return [
    name.trim(),
    amountInMinorUnits,
    currency,
    cycle,
    billing,
    source,
    date(item.trialEndDate),
  ];
}
async function owned(
  db: Pool | PoolClient,
  account: string,
  id: string,
  locked = false,
) {
  const result = await db.query(
    `SELECT ${columns} FROM subscriptions WHERE account_id=$1 AND id=$2 ${locked ? "FOR UPDATE" : ""}`,
    [account, id],
  );
  if (!result.rowCount) throw new NotFoundException();
  return result.rows[0];
}
function matchVersion(header: string | undefined, version: number) {
  if (!header) throw new HttpException("If-Match required", 428);
  if (header !== '"' + version + '"')
    throw new HttpException("Reload the current version", 412);
}
function representation(res: Response, row: { version: number }) {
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
  async list(@Req() req: Request) {
    const account = await this.identity.account(req);
    return (
      await this.options.pool.query(
        `SELECT ${columns} FROM subscriptions WHERE account_id=$1 ORDER BY created_at,id`,
        [account.id],
      )
    ).rows;
  }
  @Post()
  async create(
    @Req() req: Request,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    const data = values(fields(input, keys));
    const result = await this.options.pool.query(
      `INSERT INTO subscriptions(account_id,name,amount_in_minor_units,currency,cycle,next_billing_date,next_billing_date_source,trial_end_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${columns}`,
      [account.id, ...data],
    );
    return representation(res, result.rows[0]);
  }
  @Get(":id")
  async get(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    return representation(res, await owned(this.options.pool, account.id, id));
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
    const result = await transaction(this.options.pool, async (db) => {
      const current = await owned(db, account.id, id, true);
      matchVersion(version, current.version);
      const patch = fields(input, keys);
      if (!Object.keys(patch).length)
        throw new BadRequestException("Empty patch");
      const data = values({ ...current, ...patch });
      return (
        await db.query(
          `UPDATE subscriptions SET name=$3,amount_in_minor_units=$4,currency=$5,cycle=$6,
        next_billing_date=$7,next_billing_date_source=$8,trial_end_date=$9,version=version+1,updated_at=now()
        WHERE account_id=$1 AND id=$2 RETURNING ${columns}`,
          [account.id, id, ...data],
        )
      ).rows[0];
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
    await transaction(this.options.pool, async (db) => {
      const current = await owned(db, account.id, id, true);
      matchVersion(version, current.version);
      await db.query(
        "DELETE FROM subscriptions WHERE account_id=$1 AND id=$2",
        [account.id, id],
      );
    });
  }
}
