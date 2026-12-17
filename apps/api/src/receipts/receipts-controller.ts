import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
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
import {
  ReceiptOcrService,
  type CandidateDecisionInput,
} from "./receipt-service";

type RawBodyRequest = Request & { rawBody?: Buffer };

@Controller()
export class ReceiptsController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(ReceiptOcrService) private readonly receipts: ReceiptOcrService,
  ) {}

  // ---- C-28: Documents & Bill Attachments ----

  @Get("documents")
  async listDocuments(
    @Req() req: Request,
    @Query("subscriptionId") subscriptionId?: string,
    @Query("source") source?: string,
  ) {
    const account = await this.identity.account(req);
    if (
      subscriptionId &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        subscriptionId,
      )
    ) {
      throw new BadRequestException("Invalid subscriptionId");
    }
    return this.receipts.listDocuments(account.id, { subscriptionId, source });
  }

  @Post("documents")
  @HttpCode(201)
  async uploadDocument(@Req() req: Request, @Body() input: unknown) {
    const account = await this.identity.account(req);
    const body = fields(input, [
      "filename",
      "contentBase64",
      "subscriptionId",
      "runOcr",
    ]);
    return this.receipts.uploadDocument(account.id, {
      filename: body.filename,
      contentBase64: body.contentBase64,
      subscriptionId: body.subscriptionId,
      runOcr: body.runOcr,
    });
  }

  @Get("documents/:id")
  async getDocument(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const account = await this.identity.account(req);
    return this.receipts.getDocument(account.id, id);
  }

  @Get("documents/:id/content")
  async getDocumentContent(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const account = await this.identity.account(req);
    const doc = await this.receipts.getDocumentContent(account.id, id);
    const safeDispositionName = doc.filename.replace(/["\\\r\n]/g, "_");
    res.setHeader("Content-Type", doc.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${safeDispositionName}"`,
    );
    res.send(doc.bytes);
  }

  @Post("documents/:id/extract")
  async extractDocument(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const account = await this.identity.account(req);
    return this.receipts.requestExtraction(account.id, id);
  }

  @Delete("documents/:id")
  @HttpCode(204)
  async deleteDocument(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const account = await this.identity.account(req);
    await this.receipts.deleteDocument(account.id, id);
  }

  // ---- C-29: Receipt Forwarding Address & Inbound Email Webhook ----

  @Get("receipt-address")
  async getReceiptAddress(@Req() req: Request) {
    const account = await this.identity.account(req);
    return this.receipts.getOrCreateReceiptAddress(account.id);
  }

  @Post("receipt-address/rotate")
  async rotateReceiptAddress(@Req() req: Request) {
    const account = await this.identity.account(req);
    return this.receipts.rotateReceiptAddress(account.id);
  }

  @Post("receipt-address/disable")
  async disableReceiptAddress(@Req() req: Request) {
    const account = await this.identity.account(req);
    return this.receipts.disableReceiptAddress(account.id);
  }

  @Post("receipt-address/enable")
  async enableReceiptAddress(@Req() req: Request) {
    const account = await this.identity.account(req);
    return this.receipts.rotateReceiptAddress(account.id);
  }

  @Get("receipt-ocr/consent")
  async getOcrConsent(@Req() req: Request) {
    const account = await this.identity.account(req);
    return this.receipts.getOcrConsent(account.id);
  }

  @Post("receipt-ocr/consent")
  async setOcrConsent(@Req() req: Request, @Body() input: unknown) {
    const account = await this.identity.account(req);
    const body = fields(input, ["accepted"]);
    if (typeof body.accepted !== "boolean") {
      throw new BadRequestException("accepted must be a boolean");
    }
    return this.receipts.setOcrConsent(account.id, body.accepted);
  }

  @Post("inbound/email")
  @HttpCode(202)
  async inboundEmail(
    @Req() req: RawBodyRequest,
    @Body() body: unknown,
    @Query("provider") providerQuery?: string,
    @Headers("x-whatsubb-provider") providerHeader?: string,
  ) {
    const rawBody =
      req.rawBody ?? Buffer.from(JSON.stringify(body ?? {}), "utf8");
    const provider = providerQuery || providerHeader || "cloudflare";
    return this.receipts.handleInboundWebhook(
      rawBody,
      body,
      req.headers,
      provider,
    );
  }

  @Get("inbound/deliveries")
  async listDeliveries(@Req() req: Request) {
    const account = await this.identity.account(req);
    return this.receipts.listInboundDeliveries(account.id);
  }

  // ---- C-30 & C-31: OCR Candidates & Review-Before-Save ----

  @Get("candidates")
  async listCandidates(
    @Req() req: Request,
    @Query("state") state?: string,
  ) {
    const account = await this.identity.account(req);
    return this.receipts.listCandidates(account.id, state);
  }

  @Get("candidates/:id")
  async getCandidate(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const account = await this.identity.account(req);
    return this.receipts.getCandidate(account.id, id);
  }

  @Post("candidates/:id/decision")
  async decideCandidate(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const account = await this.identity.account(req);
    const body = fields(input, [
      "action",
      "candidateVersion",
      "targetSubscriptionId",
      "targetSubscriptionVersion",
      "fields",
    ]);
    return this.receipts.decideCandidate(
      account.id,
      id,
      body as unknown as CandidateDecisionInput,
    );
  }

  // ---- C-32: Live User Fix-Rate Metrics ----

  @Get("receipts/metrics")
  async getMetrics(@Req() req: Request) {
    const account = await this.identity.account(req);
    return this.receipts.getFixRateMetrics(account.id);
  }
}
