import "reflect-metadata";
import { resolve } from "node:path";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import express, { type Request, type Response, type NextFunction } from "express";
import { DiscoveryController } from "./discovery/discovery-controller";
import { DiscoveryService } from "./discovery/discovery-service";
import { FeedController } from "./feed/feed-controller";
import { FeedService } from "./feed/feed-service";
import { Identity, IdentityController } from "./identity";
import { LogoService, LogosController } from "./logos";
import { PaymentMethodsController } from "./payment-methods";
import { PaymentsController } from "./payments";
import { ReceiptOcrService } from "./receipts/receipt-service";
import { ReceiptsController } from "./receipts/receipts-controller";
import { RemindersController } from "./reminders-controller";
import { SpacesController } from "./spaces";
import { PromptPay, PromptPayController } from "./splits/promptpay";
import { SplitsController } from "./splits/splits-controller";
import { TrackerController } from "./tracker";
import { VehiclesController } from "./vehicles";
import { API_OPTIONS, type ApiOptions } from "./shared";

type RawBodyRequest = Request & { rawBody?: Buffer };

export async function createApi(options: ApiOptions, serveWeb = false) {
  const origin = new URL(options.origin).origin;
  @Module({
    controllers: [
      IdentityController,
      TrackerController,
      PaymentsController,
      RemindersController,
      LogosController,
      ReceiptsController,
      DiscoveryController,
      VehiclesController,
      SpacesController,
      PaymentMethodsController,
      SplitsController,
      PromptPayController,
      FeedController,
    ],
    providers: [
      Identity,
      LogoService,
      ReceiptOcrService,
      DiscoveryService,
      PromptPay,
      FeedService,
      { provide: API_OPTIONS, useValue: options },
    ],
  })
  class ApiModule {}
  const app = await NestFactory.create<NestExpressApplication>(ApiModule, {
    logger: false,
    bodyParser: false,
  });
  if (options.trustedProxy) {
    app.getHttpAdapter().getInstance().set("trust proxy", options.trustedProxy);
  }
  app.setGlobalPrefix("api/v1");

  // Capture raw body for HMAC webhook verification and allow 16 MB JSON for base64 document uploads
  const largeJsonPaths = new Set(["/api/v1/documents", "/api/v1/inbound/email"]);
  const largeParser = express.json({
    limit: "16mb",
    verify: (req, _res, buf) => {
      (req as RawBodyRequest).rawBody = Buffer.from(buf);
    },
  });
  const defaultParser = express.json({ limit: "256kb" });

  app.use((req: Request, res: Response, next: NextFunction) => {
    const parser = largeJsonPaths.has(req.path) ? largeParser : defaultParser;
    parser(req, res, next);
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Cache-Control", "no-store");
    const isSignedWebhook =
      req.method === "POST" && req.path === "/api/v1/inbound/email";
    if (
      !isSignedWebhook &&
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      req.headers.origin !== origin
    ) {
      res.sendStatus(403);
      return;
    }
    next();
  });
  if (serveWeb) app.useStaticAssets(resolve("out"));
  return app;
}
