import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { Identity } from "./identity";
import {
  DEFAULT_REMINDER_OFFSETS,
  loadReminderOffsetsMap,
  replaceReminderOffsets,
  syncSubscriptionReminders,
  validateReminderOffsets,
} from "./reminders";
import { API_OPTIONS, type ApiOptions, fields, transaction } from "./shared";

@Controller("subscriptions/:id/reminders")
export class RemindersController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(API_OPTIONS) private readonly options: ApiOptions,
  ) {}

  @Get()
  async get(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    const subRes = await this.options.pool.query<{
      reminders_enabled: boolean;
      version: number;
    }>(
      `SELECT reminders_enabled, version
       FROM subscriptions
       WHERE account_id = $1 AND id = $2`,
      [account.id, id],
    );
    if (!subRes.rowCount) throw new NotFoundException();
    const offsetsMap = await loadReminderOffsetsMap(
      this.options.pool,
      account.id,
      [id],
    );
    const offsets = offsetsMap.get(id)?.length
      ? offsetsMap.get(id)!
      : [...DEFAULT_REMINDER_OFFSETS];
    const jobsRes = await this.options.pool.query<{
      id: string;
      targetKind: string;
      targetDate: string;
      daysBefore: number;
      scheduledFor: Date;
      status: string;
      sentAt: Date | null;
    }>(
      `SELECT id,
              target_kind AS "targetKind",
              target_date::text AS "targetDate",
              days_before AS "daysBefore",
              scheduled_for AS "scheduledFor",
              status,
              sent_at AS "sentAt"
       FROM reminder_jobs
       WHERE account_id = $1 AND subscription_id = $2
         AND status IN ('pending', 'sent')
       ORDER BY scheduled_for ASC, id ASC`,
      [account.id, id],
    );
    res.setHeader("ETag", '"' + subRes.rows[0].version + '"');
    return {
      remindersEnabled: subRes.rows[0].reminders_enabled,
      accountRemindersEnabled: account.remindersEnabled,
      reminderOffsets: offsets,
      jobs: jobsRes.rows.map((job) => ({
        ...job,
        scheduledFor: job.scheduledFor.toISOString(),
        sentAt: job.sentAt ? job.sentAt.toISOString() : null,
      })),
    };
  }

  @Put()
  async update(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") ifMatch: string | undefined,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    const body = fields(input, [
      "enabled",
      "remindersEnabled",
      "offsets",
      "reminderOffsets",
    ]);
    const rawEnabled =
      body.remindersEnabled !== undefined ? body.remindersEnabled : body.enabled;
    const rawOffsets =
      body.reminderOffsets !== undefined ? body.reminderOffsets : body.offsets;

    if (rawEnabled === undefined && rawOffsets === undefined) {
      throw new BadRequestException("Empty update");
    }
    if (rawEnabled !== undefined && typeof rawEnabled !== "boolean") {
      throw new BadRequestException("Invalid remindersEnabled");
    }
    const parsedOffsets =
      rawOffsets !== undefined ? validateReminderOffsets(rawOffsets) : undefined;
    const now = this.identity.now();

    const updated = await transaction(this.options.pool, async (db) => {
      const subRes = await db.query<{
        reminders_enabled: boolean;
        version: number;
      }>(
        `SELECT reminders_enabled, version
         FROM subscriptions
         WHERE account_id = $1 AND id = $2
         FOR UPDATE`,
        [account.id, id],
      );
      if (!subRes.rowCount) throw new NotFoundException();
      const current = subRes.rows[0];
      if (ifMatch !== undefined && ifMatch !== '"' + current.version + '"') {
        throw new HttpException("Reload the current version", 412);
      }

      const nextEnabled =
        rawEnabled !== undefined ? rawEnabled : current.reminders_enabled;
      const versionRes = await db.query<{ version: number }>(
        `UPDATE subscriptions
         SET reminders_enabled = $3, version = version + 1, updated_at = now()
         WHERE account_id = $1 AND id = $2
         RETURNING version`,
        [account.id, id, nextEnabled],
      );

      if (parsedOffsets !== undefined) {
        await replaceReminderOffsets(db, account.id, id, parsedOffsets);
      }

      await syncSubscriptionReminders(db, account.id, id, now);

      const offsetsMap = await loadReminderOffsetsMap(db, account.id, [id]);
      const offsets = offsetsMap.get(id)?.length
        ? offsetsMap.get(id)!
        : [...DEFAULT_REMINDER_OFFSETS];

      return {
        version: versionRes.rows[0].version,
        remindersEnabled: nextEnabled,
        accountRemindersEnabled: account.remindersEnabled,
        reminderOffsets: offsets,
      };
    });

    res.setHeader("ETag", '"' + updated.version + '"');
    return updated;
  }
}
