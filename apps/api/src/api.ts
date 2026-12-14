import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { Request, Response, NextFunction } from "express";
import { Identity, IdentityController } from "./identity";
import { TrackerController } from "./tracker";
import { API_OPTIONS, type ApiOptions } from "./shared";

export async function createApi(options: ApiOptions) {
  const origin = new URL(options.origin).origin;
  @Module({
    controllers: [IdentityController, TrackerController],
    providers: [Identity, { provide: API_OPTIONS, useValue: options }],
  })
  class ApiModule {}
  const app = await NestFactory.create(ApiModule, { logger: false });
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
  return app;
}
