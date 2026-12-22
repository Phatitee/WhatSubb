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
  Post,
  Put,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { Pool, PoolClient } from "pg";
import { isValidMinorAmount, type Bill } from "../../../../lib/bills";
import { getNextDueAmountInMinorUnits, getNextDueDate } from "../../../../lib/cycles";
import { promptPayPayload } from "../../../../lib/promptpay";
import {
  SPLIT_LEAD_DEFAULT,
  SPLIT_LEAD_MAX,
  SPLIT_MEMBERS_MAX,
  cleanMemberName,
  isShareStatus,
  isSplitMode,
  maxLeadDays,
  planShares,
  splitStartsOn,
  type SplitMode,
} from "../../../../lib/splits";
import type { ShareQr, SplitView } from "../../../../lib/splits-api";
import { isUuid } from "../../../../lib/vehicles";
import { Identity } from "../identity";
import { syncSplitReminders, todayInTimeZone } from "../reminders";
import { API_OPTIONS, type ApiOptions, fields, transaction } from "../shared";
import { loadOwnedSubscription, type SubscriptionRow } from "../tracker";
import { PromptPay } from "./promptpay";
import {
  applyPeriodPlan,
  ensureCollections,
  loadCollections,
  loadMembers,
  loadSplit,
  nextCollection,
  periodDiffers,
  planPeriodUpdate,
  planThb,
  setShareStatus,
  syncSplit,
  toBill,
  type SplitRow,
  type StoredCollection,
} from "./split-core";

function invalid(error: string, message: string) {
  return new BadRequestException({ error, message });
}

function conflict(error: string, message: string) {
  return new ConflictException({ error, message });
}

const PLAN_ERRORS: Record<"mismatch" | "too_small" | "paid_exceeds" | "currency", [code: string, message: string]> = {
  mismatch: ["split_amounts_mismatch", "The amounts must add up to the bill."],
  too_small: ["split_too_small", "The bill is too small to split between this many people."],
  paid_exceeds: ["split_paid_exceeds", "Shares already paid come to more than the new amount."],
  currency: ["split_currency_changed", "Some shares were already paid in the bill’s old currency."],
};

function planError(reason: keyof typeof PLAN_ERRORS) {
  return conflict(...PLAN_ERRORS[reason]);
}

type SettingsInput = {
  mode: SplitMode;
  leadDays: number;
  owner: number | null;
  members: { id: string | null; name: string; amount: number | null }[];
};

function parseSettings(input: unknown): SettingsInput {
  const body = fields(input, ["mode", "leadDays", "ownerAmountInMinorUnits", "members"]);
  const mode = body.mode ?? "equal";
  if (!isSplitMode(mode)) throw invalid("split_invalid", "Invalid split");
  const leadDays = body.leadDays ?? SPLIT_LEAD_DEFAULT;
  if (typeof leadDays !== "number" || !Number.isInteger(leadDays) || leadDays < 0 || leadDays > SPLIT_LEAD_MAX)
    throw invalid("split_lead_invalid", `Choose 0 to ${SPLIT_LEAD_MAX} days.`);
  if (!Array.isArray(body.members) || !body.members.length)
    throw invalid("split_members_required", "Add at least one friend.");
  if (body.members.length > SPLIT_MEMBERS_MAX)
    throw invalid("split_too_many_members", `A split can have up to ${SPLIT_MEMBERS_MAX} friends.`);
  const custom = mode === "custom";
  const members = body.members.map((raw: unknown) => {
    const member = fields(raw, ["id", "name", "amountInMinorUnits"]);
    const name = cleanMemberName(member.name);
    if (!name) throw invalid("member_name_invalid", "Use a display name, not a phone number or email.");
    if (member.id !== undefined && !(typeof member.id === "string" && isUuid(member.id)))
      throw invalid("split_invalid", "Invalid split");
    if (custom && !isValidMinorAmount(member.amountInMinorUnits))
      throw invalid("split_amount_invalid", "Enter an amount for each friend.");
    return {
      id: (member.id as string | undefined)?.toLowerCase() ?? null,
      name,
      amount: custom ? (member.amountInMinorUnits as number) : null,
    };
  });
  const names = members.map((member) => member.name.toLocaleLowerCase());
  if (new Set(names).size !== names.length) throw invalid("member_name_taken", "Each friend needs a different name.");
  const ids = members.flatMap((member) => (member.id ? [member.id] : []));
  if (new Set(ids).size !== ids.length) throw invalid("split_invalid", "Invalid split");
  const owner = custom ? body.ownerAmountInMinorUnits : null;
  if (custom && owner !== 0 && !isValidMinorAmount(owner))
    throw invalid("split_amount_invalid", "Enter your own amount. It can be 0.");
  return { mode, leadDays, owner: owner as number | null, members };
}

/**
 * The charge that new settings apply to: the next one without a period, because a period keeps
 * its amounts once created. Only matters for a bill whose dates have different amounts.
 */
function amountToSplit(bill: Bill, split: SplitRow | null, collections: StoredCollection[], today: string): number {
  const next = split && nextCollection(bill, split, collections, today);
  return getNextDueAmountInMinorUnits(bill, next?.dueDate ?? today);
}

/** The bill has to be one that will charge again; otherwise there is nothing to collect. */
function requireChargingBill(subscription: SubscriptionRow, today: string) {
  if (subscription.status !== "active")
    throw conflict("split_bill_inactive", "Only an active bill can be split.");
  if (!getNextDueDate(toBill(subscription), today))
    throw conflict("split_bill_no_date", "Add a billing date to the bill first.");
}

type Locked = { subscription: SubscriptionRow; split: SplitRow; collections: StoredCollection[] };

@Controller("subscriptions/:id/split")
export class SplitsController {
  private readonly pool: Pool;

  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(PromptPay) private readonly promptPay: PromptPay,
    @Inject(API_OPTIONS) options: ApiOptions,
  ) {
    this.pool = options.pool;
  }

  @Get()
  async get(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SplitView> {
    const account = await this.identity.account(req);
    // The scheduler may be off or late, so opening the bill also creates what is due.
    await syncSplit(this.pool, account.id, id, account.timezone, this.identity.now());
    return this.view(res, account, id);
  }

  @Put()
  async save(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") version: string | undefined,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SplitView> {
    const account = await this.identity.account(req);
    const settings = parseSettings(input);
    const now = this.identity.now();
    const today = todayInTimeZone(now, account.timezone);
    await transaction(this.pool, async (db) => {
      const subscription = await loadOwnedSubscription(db, account.id, id, true);
      const existing = await loadSplit(db, account.id, id, true);
      if (existing) this.matchVersion(version, existing);
      requireChargingBill(subscription, today);
      const maxDays = maxLeadDays(toBill(subscription));
      if (settings.leadDays > maxDays) throw invalid("split_lead_invalid", `Choose 0 to ${maxDays} days for this bill.`);
      const collections = existing ? await loadCollections(db, account.id, id, existing.id) : [];
      const plan = planShares({
        total: amountToSplit(toBill(subscription), existing, collections, today),
        mode: settings.mode,
        ownerAmount: settings.owner,
        members: settings.members.map((member, i) => ({ id: String(i), amountInMinorUnits: member.amount })),
        existing: [],
      });
      if (!plan.ok) throw planError(plan.reason);

      const splitId = existing?.id ?? null;
      // A new or restarted split begins with the charge it can still collect for.
      const startsOn = existing?.active
        ? existing.startsOn
        : splitStartsOn(toBill(subscription), today, settings.leadDays);
      const { rows } = await db.query<{ id: string }>(
        splitId
          ? `UPDATE bill_splits
             SET mode=$3, lead_days=$4, owner_amount_in_minor_units=$5, starts_on=$6, ended_at=NULL,
                 version=version+1, updated_at=$7
             WHERE account_id=$1 AND subscription_id=$2 RETURNING id`
          : `INSERT INTO bill_splits
               (account_id, subscription_id, mode, lead_days, owner_amount_in_minor_units, starts_on, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id`,
        [account.id, id, settings.mode, settings.leadDays, settings.owner, startsOn, now],
      );
      await this.saveMembers(db, account.id, rows[0].id, settings, now);
      const split = await loadSplit(db, account.id, id);
      if (split) await ensureCollections(db, account.id, subscription, split, today, now);
    });
    return this.view(res, account, id);
  }

  /** Keeps friends that are listed, clears the name of ones that are not, and adds new ones. */
  private async saveMembers(db: PoolClient, accountId: string, splitId: string, settings: SettingsInput, now: Date) {
    const current = await loadMembers(db, accountId, splitId);
    const known = new Set(current.map((member) => member.id));
    if (settings.members.some((member) => member.id && !known.has(member.id)))
      throw conflict("member_unavailable", "One of these friends was removed. Reload the split.");
    const kept = new Set(settings.members.map((member) => member.id));
    await db.query(
      `UPDATE bill_split_members SET name = NULL, amount_in_minor_units = NULL, removed_at = $3
       WHERE account_id = $1 AND id = ANY($2::uuid[])`,
      [accountId, current.filter((member) => !kept.has(member.id)).map((member) => member.id), now],
    );
    for (const [position, member] of settings.members.entries()) {
      if (member.id) {
        await db.query(
          `UPDATE bill_split_members SET name = $3, amount_in_minor_units = $4, position = $5
           WHERE account_id = $1 AND id = $2`,
          [accountId, member.id, member.name, member.amount, position],
        );
      } else {
        await db.query(
          `INSERT INTO bill_split_members (account_id, split_id, name, amount_in_minor_units, position, created_at)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [accountId, splitId, member.name, member.amount, position, now],
        );
      }
    }
  }

  /** Stops new periods. Past ones stay, and unpaid shares can still be collected. */
  @Post("stop")
  @HttpCode(200)
  async stop(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers("if-match") version: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SplitView> {
    const account = await this.identity.account(req);
    await this.change(account.id, id, async (db, { split }) => {
      this.matchVersion(version, split);
      await db.query(
        `UPDATE bill_splits SET ended_at = COALESCE(ended_at, $3), version = version + 1, updated_at = $3
         WHERE account_id = $1 AND id = $2`,
        [account.id, split.id, this.identity.now()],
      );
    });
    return this.view(res, account, id);
  }

  @Post("collections/:collectionId/update")
  @HttpCode(200)
  async updateCurrent(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("collectionId", ParseUUIDPipe) collectionId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SplitView> {
    const account = await this.identity.account(req);
    await this.change(account.id, id, async (db, { subscription, split, collections }) => {
      const current = this.currentPeriod(collections, collectionId);
      if (!split.active) throw conflict("split_stopped", "This split was stopped.");
      const members = await loadMembers(db, account.id, split.id);
      const plan = planPeriodUpdate(toBill(subscription), split, members, current);
      if (!plan.ok) throw planError(plan.reason);
      await applyPeriodPlan(db, account.id, current, plan, this.identity.now());
    });
    return this.view(res, account, id);
  }

  /** The baht total the owner wants to collect for a bill in another currency. */
  @Put("collections/:collectionId/thb")
  async setThb(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("collectionId", ParseUUIDPipe) collectionId: string,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SplitView> {
    const account = await this.identity.account(req);
    const { amountInMinorUnits: total } = fields(input, ["amountInMinorUnits"]);
    if (!isValidMinorAmount(total)) throw invalid("thb_amount_invalid", "Enter the baht amount to collect.");
    await this.change(account.id, id, async (db, { collections }) => {
      const collection = collections.find((c) => c.id === collectionId);
      if (!collection) throw shareGone();
      if (collection.currency === "THB") throw conflict("thb_amount_not_needed", "This bill is already in baht.");
      const base = { owner: collection.ownerAmountInMinorUnits, shares: collection.shares };
      const thb = planThb(total, base, collection.shares);
      if (!thb.ok) throw planError(thb.reason);
      await applyPeriodPlan(
        db, account.id, collection,
        { ok: true, total: collection.amountInMinorUnits, currency: collection.currency, ...base, thb },
        this.identity.now(),
      );
    });
    return this.view(res, account, id);
  }

  /** Only the owner decides that a share was paid. Setting a status twice changes nothing. */
  @Post("shares/:shareId/status")
  @HttpCode(200)
  async setStatus(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("shareId", ParseUUIDPipe) shareId: string,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SplitView> {
    const account = await this.identity.account(req);
    const { status } = fields(input, ["status"]);
    if (!isShareStatus(status)) throw invalid("share_status_invalid", "Invalid status");
    await this.change(account.id, id, async (db, { collections }) => {
      this.findShare(collections, shareId);
      await setShareStatus(db, account.id, shareId, status, this.identity.now());
    });
    return this.view(res, account, id);
  }

  /** Making or sharing a QR never changes the share. */
  @Get("shares/:shareId/qr")
  async qr(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("shareId", ParseUUIDPipe) shareId: string,
  ): Promise<ShareQr> {
    const account = await this.identity.account(req);
    const subscription = await loadOwnedSubscription(this.pool, account.id, id);
    const split = await loadSplit(this.pool, account.id, id);
    if (!split) throw new NotFoundException();
    const collections = await loadCollections(this.pool, account.id, id, split.id);
    const { share, collection } = this.findShare(collections, shareId);
    if (share.status !== "unpaid") throw conflict("share_settled", "This share is not waiting for payment.");
    if (share.name === null) throw conflict("member_unavailable", "This friend was removed from the split.");
    const satang = collection.currency === "THB" ? share.amountInMinorUnits : share.thbAmountInMinorUnits;
    if (satang === null) throw conflict("thb_amount_needed", "Enter the baht amount to collect first.");
    const { displayName, ...target } = await this.promptPay.recipient(account.id);
    const amounts = new Set(
      collection.shares.map((s) => (collection.currency === "THB" ? s.amountInMinorUnits : s.thbAmountInMinorUnits)),
    );
    return {
      payload: promptPayPayload(target, satang),
      amountInMinorUnits: satang,
      service: subscription.name,
      cycle: subscription.cycle,
      dueDate: collection.dueDate,
      displayName,
      everyoneSame: amounts.size === 1,
    };
  }

  private matchVersion(header: string | undefined, split: SplitRow) {
    // No version also means the other device created the split first, so both get the same code.
    if (header !== '"' + split.version + '"')
      throw new HttpException({ error: "split_changed", message: "This split was changed. Reload it." }, header ? 412 : 428);
  }

  /** Locks the bill, then its split, and runs one change on them. */
  private async change(
    accountId: string,
    subscriptionId: string,
    action: (db: PoolClient, locked: Locked) => Promise<void>,
  ) {
    await transaction(this.pool, async (db) => {
      const subscription = await loadOwnedSubscription(db, accountId, subscriptionId, true);
      const split = await loadSplit(db, accountId, subscriptionId, true);
      if (!split) throw new NotFoundException();
      const collections = await loadCollections(db, accountId, subscriptionId, split.id);
      await action(db, { subscription, split, collections });
      await syncSplitReminders(db, accountId, subscriptionId, this.identity.now());
    });
  }

  private currentPeriod(collections: StoredCollection[], id: string): StoredCollection {
    const current = collections.at(-1);
    if (!collections.some((c) => c.id === id)) throw shareGone();
    if (current?.id !== id) throw conflict("period_not_current", "Only the current period can be updated.");
    return current;
  }

  private findShare(collections: StoredCollection[], shareId: string) {
    for (const collection of collections) {
      const share = collection.shares.find((s) => s.id === shareId);
      if (share) return { share, collection };
    }
    throw shareGone();
  }

  private async view(
    res: Response,
    account: { id: string; timezone: string },
    subscriptionId: string,
  ): Promise<SplitView> {
    const today = todayInTimeZone(this.identity.now(), account.timezone);
    const subscription = await loadOwnedSubscription(this.pool, account.id, subscriptionId);
    const [split, promptPay] = await Promise.all([
      loadSplit(this.pool, account.id, subscriptionId),
      this.promptPay.view(account.id),
    ]);
    const suggestions = await this.suggestions(account.id, subscription, split?.id ?? null);
    const bill = toBill(subscription);
    const canSplit = subscription.status === "active" && getNextDueDate(bill, today) !== null;
    if (!split) {
      return {
        version: null, active: false, settings: null, collections: [], next: null,
        amountToSplit: canSplit ? amountToSplit(bill, null, [], today) : null,
        canUpdateCurrent: false, amountsNeedReview: false, suggestions, promptPay,
      };
    }
    const [members, collections] = await Promise.all([
      loadMembers(this.pool, account.id, split.id),
      loadCollections(this.pool, account.id, subscriptionId, split.id),
    ]);
    const next = nextCollection(bill, split, collections, today);
    const current = collections.at(-1);
    const update = split.active && current ? planPeriodUpdate(bill, split, members, current) : null;
    const total = canSplit ? amountToSplit(bill, split, collections, today) : null;
    const nextPlan = next && total !== null
      ? planShares({
          total,
          mode: split.mode,
          ownerAmount: split.ownerAmountInMinorUnits,
          members,
          existing: [],
        })
      : null;
    res.setHeader("ETag", '"' + split.version + '"');
    return {
      version: split.version,
      active: split.active,
      settings: {
        mode: split.mode,
        leadDays: split.leadDays,
        ownerAmountInMinorUnits: split.ownerAmountInMinorUnits,
        members,
      },
      collections: collections
        .map(({ paidAmountInMinorUnits: _paid, paidCurrency: _currency, ...collection }) => collection)
        .reverse(),
      next,
      amountToSplit: total,
      canUpdateCurrent: Boolean(current && update?.ok && periodDiffers(current, update)),
      amountsNeedReview: nextPlan !== null && !nextPlan.ok,
      suggestions,
      promptPay,
    };
  }

  /**
   * Names the owner already uses on other bills in the same space. A space has no members of
   * its own, and using a name here gives nobody access to anything.
   */
  private async suggestions(accountId: string, subscription: SubscriptionRow, splitId: string | null): Promise<string[]> {
    if (!subscription.space) return [];
    const { rows } = await this.pool.query<{ name: string }>(
      `SELECT m.name
       FROM bill_split_members m
       JOIN bill_splits s ON s.account_id = m.account_id AND s.id = m.split_id
       JOIN subscriptions b ON b.account_id = s.account_id AND b.id = s.subscription_id
       WHERE m.account_id = $1 AND m.removed_at IS NULL AND b.id <> $2
         AND COALESCE(b.built_in_space, b.space_id::text) = $3
         AND NOT EXISTS (
           SELECT 1 FROM bill_split_members mine
           WHERE mine.account_id = $1 AND mine.split_id = $4 AND mine.removed_at IS NULL
             AND lower(mine.name) = lower(m.name)
         )
       GROUP BY m.name ORDER BY max(m.created_at) DESC, m.name LIMIT ${SPLIT_MEMBERS_MAX}`,
      [accountId, subscription.id, subscription.space, splitId],
    );
    return rows.map((row) => row.name);
  }
}

function shareGone() {
  return new NotFoundException({ error: "share_unavailable", message: "This period changed. Reload the split." });
}
