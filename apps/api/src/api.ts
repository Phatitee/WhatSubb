import "reflect-metadata";
import { resolve } from "node:path";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { Request, Response, NextFunction } from "express";
import { Identity, IdentityController } from "./identity";
import { LogoService, LogosController } from "./logos";
import { PaymentsController } from "./payments";
import { RemindersController } from "./reminders-controller";
import { TrackerController } from "./tracker";
import { API_OPTIONS, type ApiOptions } from "./shared";

export async function createApi(options: ApiOptions, serveWeb = false) {
  const origin = new URL(options.origin).origin;
  @Module({
    controllers: [
      IdentityController,
      TrackerController,
      PaymentsController,
      RemindersController,
      LogosController,
    ],
    providers: [
      Identity,
      LogoService,
      { provide: API_OPTIONS, useValue: options },
    ],
  })
  class ApiModule {}
  const app = await NestFactory.create<NestExpressApplication>(ApiModule, {
    logger: false,
  });
  if (options.trustedProxy) {
    app.getHttpAdapter().getInstance().set("trust proxy", options.trustedProxy);
  }
  app.setGlobalPrefix("api/v1");
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Cache-Control", "no-store");
    if (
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
