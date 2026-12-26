import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { FEED_FILTERS, FEED_TABS, type FeedFilter, type FeedTab } from "../../../../lib/feed";
import { Identity } from "../identity";
import { fields, resolveRequestLocale } from "../shared";
import { FeedService, parseScenario } from "./feed-service";

/** Feed for the signed-in account. Every route reads stored data; none searches the web. */
@Controller("feed")
export class FeedController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(FeedService) private readonly feed: FeedService,
  ) {}

  @Get()
  async page(
    @Req() req: Request,
    @Query("tab") tab = "for_you",
    @Query("filter") filter = "all",
    @Query("cursor") cursor?: string,
    @Query("limit") rawLimit = "20",
  ) {
    const account = await this.identity.account(req);
    if (!(FEED_TABS as readonly string[]).includes(tab)) throw new BadRequestException("Invalid tab");
    if (!(FEED_FILTERS as readonly string[]).includes(filter)) throw new BadRequestException("Invalid filter");
    const limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new BadRequestException("Invalid limit");
    if (cursor !== undefined && (typeof cursor !== "string" || !/^[\w-]{1,200}$/.test(cursor))) throw new BadRequestException("Invalid cursor");
    return this.feed.page(
      { ...account, locale: resolveRequestLocale(account.locale, req) },
      { tab: tab as FeedTab, filter: filter as FeedFilter, cursor: cursor ?? null, limit },
    );
  }

  @Get("preferences")
  async preferences(@Req() req: Request) {
    const account = await this.identity.account(req);
    return { preferences: await this.feed.preferences(account.id), options: this.feed.preferenceOptions() };
  }

  @Patch("preferences")
  async updatePreferences(@Req() req: Request, @Body() input: unknown) {
    const account = await this.identity.account(req);
    const body = fields(input, ["country", "mobileProvider", "internetProvider", "internetPlan", "internetMonthlyMinor", "memberships", "student", "priorServices"]);
    if (!Object.keys(body).length) throw new BadRequestException("Empty patch");
    return { preferences: await this.feed.updatePreferences(account.id, body), options: this.feed.preferenceOptions() };
  }

  @Put("plans/:subscriptionId")
  @HttpCode(204)
  async confirmPlan(@Req() req: Request, @Param("subscriptionId", ParseUUIDPipe) id: string, @Body() input: unknown) {
    const account = await this.identity.account(req);
    const raw = fields(input, ["planName"]).planName;
    const plan = typeof raw === "string" ? raw.normalize("NFC").replace(/\s+/g, " ").trim() : raw;
    if (plan !== null && (typeof plan !== "string" || !plan || plan.length > 120 || plan.includes("\0"))) throw new BadRequestException("Invalid planName");
    await this.feed.confirmPlan(account.id, id, plan);
  }

  @Post("scenarios/preview")
  @HttpCode(200)
  async preview(@Req() req: Request, @Body() input: unknown) {
    const account = await this.identity.account(req);
    return this.feed.preview(
      { ...account, locale: resolveRequestLocale(account.locale, req) },
      parseScenario(fields(input, ["subscriptionId", "offerId", "target", "terms"])),
    );
  }

  /** Brings back every hidden card. */
  @Delete("hidden")
  @HttpCode(204)
  async showHidden(@Req() req: Request) {
    const account = await this.identity.account(req);
    await this.feed.showHiddenAgain(account.id);
  }

  @Get("items/:id")
  async detail(@Req() req: Request, @Param("id") id: string) {
    const account = await this.identity.account(req);
    return this.feed.detail({ ...account, locale: resolveRequestLocale(account.locale, req) }, id);
  }

  @Put("items/:id/saved")
  @HttpCode(204)
  async save(@Req() req: Request, @Param("id") id: string) {
    const account = await this.identity.account(req);
    await this.feed.setItemState(account.id, id, "saved_at", true);
  }

  @Delete("items/:id/saved")
  @HttpCode(204)
  async unsave(@Req() req: Request, @Param("id") id: string) {
    const account = await this.identity.account(req);
    await this.feed.setItemState(account.id, id, "saved_at", false);
  }

  @Put("items/:id/hidden")
  @HttpCode(204)
  async hide(@Req() req: Request, @Param("id") id: string) {
    const account = await this.identity.account(req);
    await this.feed.setItemState(account.id, id, "hidden_at", true);
  }

  @Delete("items/:id/hidden")
  @HttpCode(204)
  async unhide(@Req() req: Request, @Param("id") id: string) {
    const account = await this.identity.account(req);
    await this.feed.setItemState(account.id, id, "hidden_at", false);
  }
}
