import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { Identity } from "../identity";
import { fields } from "../shared";
import { DiscoveryService } from "./discovery-service";

@Controller()
export class DiscoveryController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
  ) {}

  @Get("review/summary")
  async summary(@Req() req: Request) {
    const account = await this.identity.account(req);
    return this.discovery.summary(account.id);
  }

  @Get("review/candidates")
  async list(@Req() req: Request, @Query("state") state?: string) {
    const account = await this.identity.account(req);
    return this.discovery.list(account.id, state);
  }

  @Get("review/candidates/:id")
  async get(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    const account = await this.identity.account(req);
    return this.discovery.get(account.id, id);
  }

  @Post("review/candidates/bulk-confirm")
  @HttpCode(200)
  async bulkConfirm(@Req() req: Request, @Body() input: unknown) {
    const account = await this.identity.account(req);
    const body = fields(input, ["items"]);
    return this.discovery.bulkConfirm(account.id, body.items);
  }

  @Post("review/candidates/:id/confirm")
  @HttpCode(200)
  async confirm(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() input: unknown) {
    const account = await this.identity.account(req);
    const body = fields(input, ["fields", "allowDuplicate"]);
    return this.discovery.confirm(account.id, id, body);
  }

  @Post("review/candidates/:id/link")
  @HttpCode(200)
  async link(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() input: unknown) {
    const account = await this.identity.account(req);
    const body = fields(input, ["subscriptionId"]);
    return this.discovery.link(account.id, id, body.subscriptionId);
  }

  @Post("review/candidates/:id/dismiss")
  @HttpCode(200)
  async dismiss(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() input: unknown) {
    const account = await this.identity.account(req);
    const body = fields(input, ["reason"]);
    return this.discovery.dismiss(account.id, id, body.reason);
  }

  @Post("review/duplicates")
  @HttpCode(200)
  async duplicates(@Req() req: Request, @Body() input: unknown) {
    const account = await this.identity.account(req);
    const body = fields(input, ["name", "currency", "billingAccount", "excludeSubscriptionId"]);
    return this.discovery.duplicates(account.id, body);
  }

  @Get("ignore-rules")
  async ignoreRules(@Req() req: Request) {
    const account = await this.identity.account(req);
    return this.discovery.ignoreRules(account.id);
  }

  @Post("ignore-rules/:id/revoke")
  @HttpCode(204)
  async revokeRule(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    const account = await this.identity.account(req);
    await this.discovery.revokeRule(account.id, id);
  }

  @Get("notifications")
  async notifications(@Req() req: Request) {
    const account = await this.identity.account(req);
    return this.discovery.notifications(account.id);
  }

  @Post("notifications/read-all")
  @HttpCode(200)
  async readAll(@Req() req: Request) {
    const account = await this.identity.account(req);
    return { marked: await this.discovery.markAllRead(account.id) };
  }

  @Post("notifications/:id/read")
  @HttpCode(204)
  async read(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    const account = await this.identity.account(req);
    await this.discovery.markRead(account.id, id);
  }

  @Get("email-accounts")
  async emailAccounts(@Req() req: Request) {
    const account = await this.identity.account(req);
    return {
      gmailAvailable: this.discovery.gmailAvailable(),
      accounts: await this.discovery.listEmailAccounts(account.id),
    };
  }

  @Post("email-accounts/gmail/connect")
  @HttpCode(200)
  async connectGmail(@Req() req: Request, @Body() input: unknown) {
    const account = await this.identity.account(req);
    const body = fields(input ?? {}, ["rangeDays"]);
    return this.discovery.startGmailConnect(account.id, body.rangeDays);
  }

  @Get("email-accounts/gmail/callback")
  async gmailCallback(
    @Req() req: Request,
    @Res() res: Response,
    @Query("state") state?: string,
    @Query("code") code?: string,
    @Query("error") error?: string,
  ) {
    let accountId: string;
    try {
      accountId = (await this.identity.account(req)).id;
    } catch {
      res.redirect(302, "/login/?next=/app/account/%23email-sync");
      return;
    }
    if (error || !state || !code) {
      res.redirect(302, "/app/account/?gmail=cancelled#email-sync");
      return;
    }
    try {
      await this.discovery.completeGmailConnect(accountId, state, code);
      res.redirect(302, "/app/account/?gmail=connected#email-sync");
    } catch {
      res.redirect(302, "/app/account/?gmail=failed#email-sync");
    }
  }

  @Get("email-accounts/:id/jobs")
  async jobs(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    const account = await this.identity.account(req);
    return this.discovery.listJobs(account.id, id);
  }

  @Post("email-accounts/:id/sync")
  @HttpCode(202)
  async sync(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() input: unknown) {
    const account = await this.identity.account(req);
    const body = fields(input ?? {}, ["rangeDays"]);
    return this.discovery.startSync(account.id, id, body.rangeDays);
  }

  @Delete("email-accounts/:id")
  @HttpCode(204)
  async disconnect(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    const account = await this.identity.account(req);
    await this.discovery.disconnect(account.id, id);
  }
}
