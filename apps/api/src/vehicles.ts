import {
  BadRequestException,
  Body,
  ConflictException,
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
  VEHICLE_MAKE_MODEL_MAX,
  VEHICLE_REGISTRATION_MAX,
  cleanOptionalText,
  cleanVehicleName,
  isUuid,
  type Vehicle,
} from "../../../lib/vehicles";
import { Identity } from "./identity";
import { syncSubscriptionReminders } from "./reminders";
import { API_OPTIONS, type ApiOptions, fields, transaction } from "./shared";

// C-10: vehicle profiles. Account-owned; never holds money or dates (those stay on bills).
// Names and registrations are never logged.

export const vehicleColumns = `id, name, registration, make_model AS "makeModel",
  archived_at AS "archivedAt", version`;

type VehicleRow = Vehicle;

function representation(res: Response, row: VehicleRow) {
  res.setHeader("ETag", '"' + row.version + '"');
  return row;
}

function matchVersion(header: string | undefined, version: number) {
  if (!header) throw new HttpException("If-Match required", 428);
  if (header !== '"' + version + '"')
    throw new HttpException("Reload the current version", 412);
}

function validateDetails(
  input: Record<string, unknown>,
  current?: VehicleRow,
): { name: string; registration: string | null; makeModel: string | null } {
  const name = cleanVehicleName(input.name ?? current?.name);
  if (name === undefined) throw new BadRequestException("Invalid name");
  const registration =
    input.registration === undefined
      ? (current?.registration ?? null)
      : cleanOptionalText(input.registration, VEHICLE_REGISTRATION_MAX);
  if (registration === undefined) throw new BadRequestException("Invalid registration");
  const makeModel =
    input.makeModel === undefined
      ? (current?.makeModel ?? null)
      : cleanOptionalText(input.makeModel, VEHICLE_MAKE_MODEL_MAX);
  if (makeModel === undefined) throw new BadRequestException("Invalid makeModel");
  return { name, registration, makeModel };
}

async function loadOwnedVehicle(
  db: Pool | PoolClient,
  account: string,
  id: string,
  locked = false,
): Promise<VehicleRow> {
  const { rows } = await db.query<VehicleRow>(
    `SELECT ${vehicleColumns} FROM vehicles WHERE account_id=$1 AND id=$2 ${locked ? "FOR UPDATE" : ""}`,
    [account, id],
  );
  if (!rows.length) throw new NotFoundException();
  return rows[0];
}

/** A unique-name clash on an active vehicle: report the existing one so a retry can use it. */
async function nameTaken(db: Pool | PoolClient, account: string, name: string, exceptId?: string) {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM vehicles
     WHERE account_id=$1 AND archived_at IS NULL AND lower(btrim(name)) = lower($2)
       AND ($3::uuid IS NULL OR id <> $3::uuid)`,
    [account, name, exceptId ?? null],
  );
  return rows[0]?.id ?? null;
}

function nameTakenError(vehicleId: string) {
  return new ConflictException({
    error: "vehicle_name_taken",
    message: "You already have a vehicle with this name.",
    vehicleId,
  });
}

function isUniqueViolation(error: unknown) {
  return (error as { code?: string })?.code === "23505";
}

/** Archived since the client listed it, or never the account's: the client reloads its list. */
export function vehicleUnavailable() {
  return new BadRequestException({ error: "vehicle_unavailable", message: "Invalid vehicle" });
}

/**
 * Checks that a bill may point at this vehicle: it must belong to the same account and,
 * unless the bill already points at it, must not be archived. The row is share-locked so an
 * archive running at the same time cannot miss the new bill.
 */
export async function assertLinkableVehicle(
  db: PoolClient,
  account: string,
  vehicleId: string,
  currentVehicleId: string | null = null,
) {
  if (!isUuid(vehicleId)) throw new BadRequestException("Invalid vehicle");
  const { rows } = await db.query<{ archived: boolean }>(
    `SELECT archived_at IS NOT NULL AS archived FROM vehicles
     WHERE account_id=$1 AND id=$2 FOR SHARE`,
    [account, vehicleId],
  );
  if (!rows.length) throw vehicleUnavailable();
  if (rows[0].archived && vehicleId !== currentVehicleId) throw vehicleUnavailable();
}

@Controller("vehicles")
export class VehiclesController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(API_OPTIONS) private readonly options: ApiOptions,
  ) {}

  @Get()
  async list(@Req() req: Request, @Query("include") include: string | undefined) {
    const account = await this.identity.account(req);
    if (include !== undefined && include !== "archived")
      throw new BadRequestException("Invalid include");
    const { rows } = await this.options.pool.query<VehicleRow>(
      `SELECT ${vehicleColumns} FROM vehicles
       WHERE account_id=$1 ${include === "archived" ? "" : "AND archived_at IS NULL"}
       ORDER BY archived_at NULLS FIRST, created_at, id`,
      [account.id],
    );
    return rows;
  }

  @Post()
  async create(
    @Req() req: Request,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    const data = validateDetails(fields(input, ["name", "registration", "makeModel"]));
    const existing = await nameTaken(this.options.pool, account.id, data.name);
    if (existing) throw nameTakenError(existing);
    try {
      const { rows } = await this.options.pool.query<VehicleRow>(
        `INSERT INTO vehicles (account_id, name, registration, make_model)
         VALUES ($1,$2,$3,$4) RETURNING ${vehicleColumns}`,
        [account.id, data.name, data.registration, data.makeModel],
      );
      res.status(201);
      return representation(res, rows[0]);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const winner = await nameTaken(this.options.pool, account.id, data.name);
      if (winner) throw nameTakenError(winner);
      throw error;
    }
  }

  @Get(":id")
  async get(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    return representation(res, await loadOwnedVehicle(this.options.pool, account.id, id));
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
    const patch = fields(input, ["name", "registration", "makeModel"]);
    if (!Object.keys(patch).length) throw new BadRequestException("Empty patch");
    const updated = await transaction(this.options.pool, async (db) => {
      const current = await loadOwnedVehicle(db, account.id, id, true);
      matchVersion(version, current.version);
      const data = validateDetails(patch, current);
      if (current.archivedAt === null) {
        const clash = await nameTaken(db, account.id, data.name, id);
        if (clash) throw nameTakenError(clash);
      }
      const { rows } = await db.query<VehicleRow>(
        `UPDATE vehicles SET name=$3, registration=$4, make_model=$5,
           version=version+1, updated_at=now()
         WHERE account_id=$1 AND id=$2 RETURNING ${vehicleColumns}`,
        [account.id, id, data.name, data.registration, data.makeModel],
      );
      return rows[0];
    });
    return representation(res, updated);
  }

  /**
   * Archives a vehicle. The caller states what happens to its active bills ("keep" or
   * "cancel") and lists the active bills it showed the user; if that list is out of date,
   * nothing changes and 409 asks the user to look again. No bill or payment is deleted.
   */
  @Post(":id/archive")
  @HttpCode(200)
  async archive(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") version: string | undefined,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    const now = this.identity.now();
    const body = fields(input, ["activeBills", "billIds"]);
    if (body.activeBills !== "keep" && body.activeBills !== "cancel")
      throw new BadRequestException("Choose what happens to active bills");
    if (!Array.isArray(body.billIds) || body.billIds.length > 500 || !body.billIds.every(isUuid))
      throw new BadRequestException("Invalid billIds");
    const shown = new Set(body.billIds as string[]);
    const archived = await transaction(this.options.pool, async (db) => {
      // Bills first, then the vehicle: the same order as editing a bill, so the two cannot deadlock.
      await db.query(
        "SELECT 1 FROM subscriptions WHERE account_id=$1 AND vehicle_id=$2 ORDER BY id FOR UPDATE",
        [account.id, id],
      );
      const current = await loadOwnedVehicle(db, account.id, id, true);
      matchVersion(version, current.version);
      if (current.archivedAt !== null) throw new ConflictException({ error: "already_archived" });
      // Read again under the vehicle lock: a bill linked in the meantime must be in the check.
      const { rows: active } = await db.query<{ id: string }>(
        `SELECT id FROM subscriptions
         WHERE account_id=$1 AND vehicle_id=$2 AND status='active'
         ORDER BY id`,
        [account.id, id],
      );
      if (active.length !== shown.size || active.some((bill) => !shown.has(bill.id))) {
        throw new ConflictException({
          error: "active_bills_changed",
          message: "This vehicle's bills changed. Review them and try again.",
          billIds: active.map((bill) => bill.id),
        });
      }
      if (body.activeBills === "cancel") {
        for (const bill of active) {
          await db.query(
            `UPDATE subscriptions SET status='cancelled', version=version+1, updated_at=now()
             WHERE account_id=$1 AND id=$2`,
            [account.id, bill.id],
          );
          await syncSubscriptionReminders(db, account.id, bill.id, now);
        }
      }
      const { rows } = await db.query<VehicleRow>(
        `UPDATE vehicles SET archived_at=$3, version=version+1, updated_at=now()
         WHERE account_id=$1 AND id=$2 RETURNING ${vehicleColumns}`,
        [account.id, id, now],
      );
      return rows[0];
    });
    return representation(res, archived);
  }

  @Post(":id/restore")
  @HttpCode(200)
  async restore(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") version: string | undefined,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    fields(input ?? {}, []);
    const restored = await transaction(this.options.pool, async (db) => {
      const current = await loadOwnedVehicle(db, account.id, id, true);
      matchVersion(version, current.version);
      if (current.archivedAt === null) return current;
      const clash = await nameTaken(db, account.id, current.name, id);
      if (clash) throw nameTakenError(clash);
      const { rows } = await db.query<VehicleRow>(
        `UPDATE vehicles SET archived_at=NULL, version=version+1, updated_at=now()
         WHERE account_id=$1 AND id=$2 RETURNING ${vehicleColumns}`,
        [account.id, id],
      );
      return rows[0];
    });
    return representation(res, restored);
  }

  /** Deletes a vehicle that no bill points at. A vehicle with bills can only be archived. */
  @Delete(":id")
  @HttpCode(204)
  async remove(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") version: string | undefined,
  ) {
    const account = await this.identity.account(req);
    await transaction(this.options.pool, async (db) => {
      const current = await loadOwnedVehicle(db, account.id, id, true);
      matchVersion(version, current.version);
      const { rows } = await db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM subscriptions WHERE account_id=$1 AND vehicle_id=$2",
        [account.id, id],
      );
      if (rows[0].n > 0) {
        throw new ConflictException({
          error: "vehicle_has_bills",
          message: "This vehicle still has bills. Archive it instead, or move its bills first.",
        });
      }
      await db.query("DELETE FROM vehicles WHERE account_id=$1 AND id=$2", [account.id, id]);
    });
  }
}
