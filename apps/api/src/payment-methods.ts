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
  Patch,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { Pool, PoolClient } from "pg";
import {
  PAYMENT_ISSUER_MAX,
  PAYMENT_LABEL_MAX,
  cleanLast4,
  cleanPaymentText,
  hasPaymentSecret,
  isPaymentColor,
  isPaymentKind,
  type PaymentMethod,
  type PaymentMethodInput,
} from "../../../lib/payment-methods";
import { Identity } from "./identity";
import { API_OPTIONS, type ApiOptions, fields, transaction } from "./shared";

// C-07. Account-owned labels for how a bill is paid. Labels, issuers and digits are never
// logged, and a refused value is never repeated in the answer.

const columns = "id, kind, label, issuer, last4, color, version";
const inputKeys = ["kind", "label", "issuer", "last4", "color"] as const;

function secretError() {
  return new BadRequestException({
    error: "payment_secret_not_accepted",
    message: "Only the last 4 digits can be saved.",
  });
}

function validate(item: Record<string, unknown>): PaymentMethodInput {
  for (const key of ["label", "issuer"] as const) {
    const value = item[key];
    if (typeof value === "string" && hasPaymentSecret(value)) throw secretError();
  }
  const last4 = cleanLast4(item.last4);
  if (last4 === undefined) {
    if (typeof item.last4 === "string" && item.last4.replace(/\D/g, "").length > 4) throw secretError();
    throw new BadRequestException("Invalid last4");
  }
  const label = cleanPaymentText(item.label, PAYMENT_LABEL_MAX);
  if (!label) throw new BadRequestException("Invalid label");
  const issuer = cleanPaymentText(item.issuer, PAYMENT_ISSUER_MAX);
  if (issuer === undefined) throw new BadRequestException("Invalid issuer");
  if (!isPaymentKind(item.kind)) throw new BadRequestException("Invalid kind");
  if (!isPaymentColor(item.color)) throw new BadRequestException("Invalid color");
  return { kind: item.kind, label, issuer, last4, color: item.color };
}

function representation(res: Response, row: PaymentMethod) {
  res.setHeader("ETag", '"' + row.version + '"');
  return row;
}

async function lockOwned(db: PoolClient, account: string, id: string, version: string | undefined) {
  const { rows } = await db.query<PaymentMethod>(
    `SELECT ${columns} FROM payment_methods WHERE account_id=$1 AND id=$2 FOR UPDATE`,
    [account, id],
  );
  if (!rows.length) throw new NotFoundException();
  if (!version) throw new HttpException("If-Match required", 428);
  if (version !== '"' + rows[0].version + '"') throw new HttpException("Reload the current version", 412);
  return rows[0];
}

/** The same label and digits exist: report that one so a retried create can use it. */
async function takenError(db: Pool, account: string, input: PaymentMethodInput) {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM payment_methods
     WHERE account_id=$1 AND lower(label)=lower($2) AND COALESCE(last4,'')=COALESCE($3,'')`,
    [account, input.label, input.last4],
  );
  return new ConflictException({
    error: "payment_method_taken",
    message: "You already have this payment method.",
    ...(rows.length ? { paymentMethodId: rows[0].id } : {}),
  });
}

function isUniqueViolation(error: unknown) {
  return (error as { code?: string })?.code === "23505";
}

/** A bill may only use a method of its own account. Share-locked against a delete running now. */
export async function assertLinkablePaymentMethod(db: PoolClient, account: string, id: string) {
  const { rowCount } = await db.query(
    "SELECT 1 FROM payment_methods WHERE account_id=$1 AND id=$2 FOR SHARE",
    [account, id],
  );
  if (!rowCount)
    throw new BadRequestException({ error: "payment_method_unavailable", message: "Invalid payment method" });
}

@Controller("payment-methods")
export class PaymentMethodsController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(API_OPTIONS) private readonly options: ApiOptions,
  ) {}

  @Get()
  async list(@Req() req: Request) {
    const account = await this.identity.account(req);
    const { rows } = await this.options.pool.query<PaymentMethod>(
      `SELECT ${columns} FROM payment_methods WHERE account_id=$1 ORDER BY created_at, id`,
      [account.id],
    );
    return rows;
  }

  @Post()
  async create(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const account = await this.identity.account(req);
    const input = validate(fields(body, inputKeys));
    try {
      const { rows } = await this.options.pool.query<PaymentMethod>(
        `INSERT INTO payment_methods (account_id, kind, label, issuer, last4, color)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${columns}`,
        [account.id, input.kind, input.label, input.issuer, input.last4, input.color],
      );
      return representation(res, rows[0]);
    } catch (error) {
      if (isUniqueViolation(error)) throw await takenError(this.options.pool, account.id, input);
      throw error;
    }
  }

  @Patch(":id")
  async edit(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") version: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    const patch = fields(body, inputKeys);
    if (!Object.keys(patch).length) throw new BadRequestException("Empty patch");
    let input: PaymentMethodInput | undefined;
    try {
      const saved = await transaction(this.options.pool, async (db) => {
        const current = await lockOwned(db, account.id, id, version);
        input = validate({ ...current, ...patch });
        const { rows } = await db.query<PaymentMethod>(
          `UPDATE payment_methods
           SET kind=$3, label=$4, issuer=$5, last4=$6, color=$7, version=version+1, updated_at=now()
           WHERE account_id=$1 AND id=$2 RETURNING ${columns}`,
          [account.id, id, input.kind, input.label, input.issuer, input.last4, input.color],
        );
        return rows[0];
      });
      return representation(res, saved);
    } catch (error) {
      if (input && isUniqueViolation(error)) throw await takenError(this.options.pool, account.id, input);
      throw error;
    }
  }

  /** Its bills stay, with no method set. No due date, status, reminder or payment changes. */
  @Delete(":id")
  async remove(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") version: string | undefined,
  ) {
    const account = await this.identity.account(req);
    return transaction(this.options.pool, async (db) => {
      // Bills first, then the method: the same order as editing a bill, so the two cannot deadlock.
      await db.query(
        "SELECT 1 FROM subscriptions WHERE account_id=$1 AND payment_method_id=$2 ORDER BY id FOR UPDATE",
        [account.id, id],
      );
      await lockOwned(db, account.id, id, version);
      const released = await db.query(
        `UPDATE subscriptions SET payment_method_id=NULL, version=version+1, updated_at=now()
         WHERE account_id=$1 AND payment_method_id=$2`,
        [account.id, id],
      );
      await db.query("DELETE FROM payment_methods WHERE account_id=$1 AND id=$2", [account.id, id]);
      return { id, releasedBills: released.rowCount ?? 0 };
    });
  }
}
