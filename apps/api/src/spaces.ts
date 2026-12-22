import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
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
import { cleanSpaceName, isReservedSpaceName, type BillSpace } from "../../../lib/spaces";
import { Identity } from "./identity";
import { API_OPTIONS, type ApiOptions, fields, transaction } from "./shared";

// The user's own bill spaces. Account-owned; names are never logged. Home and Vehicles are
// built in and cannot be created, renamed or archived here.

const spaceColumns = "id, name, version";

function representation(res: Response, row: BillSpace) {
  res.setHeader("ETag", '"' + row.version + '"');
  return row;
}

function validateName(input: unknown): string {
  const name = cleanSpaceName(fields(input, ["name"]).name);
  if (name === undefined) throw new BadRequestException("Invalid name");
  if (isReservedSpaceName(name))
    throw new BadRequestException({ error: "space_name_reserved", message: "That name is used by the app." });
  return name;
}

/** An active space of the account with this version, locked for a change. */
async function lockOwnedSpace(db: PoolClient, account: string, id: string, version: string | undefined) {
  const { rows } = await db.query<BillSpace>(
    `SELECT ${spaceColumns} FROM bill_spaces
     WHERE account_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE`,
    [account, id],
  );
  if (!rows.length) throw new NotFoundException();
  if (!version) throw new HttpException("If-Match required", 428);
  if (version !== '"' + rows[0].version + '"') throw new HttpException("Reload the current version", 412);
  return rows[0];
}

/** A name clash on an active space: report the existing one so a retry can use it. */
async function nameTakenError(db: Pool, account: string, name: string) {
  const { rows } = await db.query<{ id: string }>(
    "SELECT id FROM bill_spaces WHERE account_id=$1 AND archived_at IS NULL AND lower(name)=lower($2)",
    [account, name],
  );
  return new ConflictException({
    error: "space_name_taken",
    message: "You already have a space with this name.",
    ...(rows.length ? { spaceId: rows[0].id } : {}),
  });
}

function isUniqueViolation(error: unknown) {
  return (error as { code?: string })?.code === "23505";
}

/**
 * Checks that a bill may be put in this space: it must be an active space of the same account.
 * The row is share-locked so an archive running at the same time cannot miss the bill.
 */
export async function assertLinkableSpace(db: PoolClient, account: string, spaceId: string) {
  const { rowCount } = await db.query(
    "SELECT 1 FROM bill_spaces WHERE account_id=$1 AND id=$2 AND archived_at IS NULL FOR SHARE",
    [account, spaceId],
  );
  if (!rowCount)
    throw new BadRequestException({ error: "space_unavailable", message: "Invalid space" });
}

@Controller("spaces")
export class SpacesController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(API_OPTIONS) private readonly options: ApiOptions,
  ) {}

  @Get()
  async list(@Req() req: Request) {
    const account = await this.identity.account(req);
    const { rows } = await this.options.pool.query<BillSpace>(
      `SELECT ${spaceColumns} FROM bill_spaces
       WHERE account_id=$1 AND archived_at IS NULL ORDER BY created_at, id`,
      [account.id],
    );
    return rows;
  }

  @Post()
  async create(@Req() req: Request, @Body() input: unknown, @Res({ passthrough: true }) res: Response) {
    const account = await this.identity.account(req);
    const name = validateName(input);
    try {
      const { rows } = await this.options.pool.query<BillSpace>(
        `INSERT INTO bill_spaces (account_id, name) VALUES ($1,$2) RETURNING ${spaceColumns}`,
        [account.id, name],
      );
      res.status(201);
      return representation(res, rows[0]);
    } catch (error) {
      if (isUniqueViolation(error)) throw await nameTakenError(this.options.pool, account.id, name);
      throw error;
    }
  }

  @Patch(":id")
  async rename(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") version: string | undefined,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    const name = validateName(input);
    try {
      const renamed = await transaction(this.options.pool, async (db) => {
        await lockOwnedSpace(db, account.id, id, version);
        const { rows } = await db.query<BillSpace>(
          `UPDATE bill_spaces SET name=$3, version=version+1, updated_at=now()
           WHERE account_id=$1 AND id=$2 RETURNING ${spaceColumns}`,
          [account.id, id, name],
        );
        return rows[0];
      });
      return representation(res, renamed);
    } catch (error) {
      if (isUniqueViolation(error)) throw await nameTakenError(this.options.pool, account.id, name);
      throw error;
    }
  }

  /**
   * Archives a space. Its bills become ordinary bills again; no bill or payment is deleted and
   * no due date, status or reminder changes.
   */
  @Post(":id/archive")
  @HttpCode(200)
  async archive(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") version: string | undefined,
    @Body() input: unknown,
  ) {
    const account = await this.identity.account(req);
    fields(input ?? {}, []);
    return transaction(this.options.pool, async (db) => {
      // Bills first, then the space: the same order as editing a bill, so the two cannot deadlock.
      await db.query(
        "SELECT 1 FROM subscriptions WHERE account_id=$1 AND space_id=$2 ORDER BY id FOR UPDATE",
        [account.id, id],
      );
      await lockOwnedSpace(db, account.id, id, version);
      const released = await db.query(
        `UPDATE subscriptions SET space_id=NULL, version=version+1, updated_at=now()
         WHERE account_id=$1 AND space_id=$2`,
        [account.id, id],
      );
      await db.query(
        `UPDATE bill_spaces SET archived_at=$3, version=version+1, updated_at=now()
         WHERE account_id=$1 AND id=$2`,
        [account.id, id, this.identity.now()],
      );
      return { id, releasedBills: released.rowCount ?? 0 };
    });
  }
}
