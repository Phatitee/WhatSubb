import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { createApi } from "../../apps/api/src/api";
import { receiptOptionsFromEnv } from "../../apps/api/src/receipts/config";
import { ReceiptOcrService } from "../../apps/api/src/receipts/receipt-service";
import { documentStorageFromEnv } from "../../apps/api/src/receipts/storage";

const storageEnv = {
  RECEIPT_STORAGE_DRIVER: "r2",
  RECEIPT_S3_BUCKET: "synthetic-receipts",
  RECEIPT_S3_ENDPOINT: "https://storage.example.test",
  RECEIPT_S3_ACCESS_KEY_ID: "test-access-key",
  RECEIPT_S3_SECRET_ACCESS_KEY: "test-secret-key",
};
const production = {
  ...storageEnv,
  NODE_ENV: "production",
  CI: "false",
  RECEIPT_OCR_PROVIDER: "openrouter",
  OPENROUTER_API_KEY: "test-openrouter-key",
  INBOUND_WEBHOOK_SECRET: "test-webhook-secret",
  INBOUND_EMAIL_DOMAIN: "receipts.example.test",
} as const;

it("configures production integrations independently without fake OCR or local storage fallbacks", () => {
  for (const key of Object.keys(storageEnv)) {
    expect(receiptOptionsFromEnv({ ...production, [key]: "" }).storage, key).toBeNull();
  }
  expect(receiptOptionsFromEnv({ ...production, RECEIPT_STORAGE_DRIVER: "local" }).storage).toBeNull();
  expect(receiptOptionsFromEnv({ ...production, RECEIPT_S3_ENDPOINT: "http://storage.example.test" }).storage).toBeNull();
  expect(receiptOptionsFromEnv({ ...production, RECEIPT_OCR_PROVIDER: "fake" }).ocrExtractor).toBeNull();
  expect(receiptOptionsFromEnv({ ...production, OPENROUTER_API_KEY: "" })).toMatchObject({
    ocrExtractor: null, storage: { kind: "s3" }, inboundDomain: "receipts.example.test",
  });
  expect(receiptOptionsFromEnv({ ...production, CI: "true" }).ocrExtractor).toBeNull();
  expect(receiptOptionsFromEnv({ ...production, INBOUND_EMAIL_DOMAIN: "invalid/address" }).inboundDomain).toBeNull();
  expect(receiptOptionsFromEnv({ ...production, INBOUND_WEBHOOK_SECRET: "" }).inboundDomain).toBeNull();
  expect(receiptOptionsFromEnv(production)).toMatchObject({
    storage: { kind: "s3" }, ocrExtractor: { providerName: "openrouter" },
  });
  expect(receiptOptionsFromEnv({
    ...production, RECEIPT_OCR_PROVIDER: "gemini", GEMINI_API_KEY: "test-gemini-key",
  }).ocrExtractor?.providerName).toBe("gemini");
  expect(receiptOptionsFromEnv({ NODE_ENV: "development" }).ocrExtractor?.providerName).toBe("fake");
  expect(receiptOptionsFromEnv({ NODE_ENV: "development", RENDER: "true" })).toMatchObject({
    storage: null, ocrExtractor: null, inboundDomain: null,
  });
});

it.each([false, true])("starts with production providers configured = %s and keeps receipt routes registered", async (configured) => {
  const pool = new Pool();
  const receiptOcr = receiptOptionsFromEnv(configured ? production : { NODE_ENV: "production" });
  const app = await createApi({
    pool,
    origin: "http://whatsubb.example.test",
    sendCode: async () => {},
    receiptOcr,
  });
  try {
    await app.listen(0, "127.0.0.1");
    const api = `${await app.getUrl()}/api/v1`;
    expect((await fetch(`${api}/me`)).status).toBe(401);
    for (const path of ["documents", "receipt-address", "inbound/deliveries", "review/candidates", "review/summary", "notifications", "email-accounts", "receipts/metrics"]) {
      expect((await fetch(`${api}/${path}`)).status, path).toBe(401);
    }
    const webhook = await fetch(`${api}/inbound/email`, { method: "POST" });
    expect(webhook.status).toBe(configured ? 401 : 503);
    if (!configured) {
      expect(await webhook.json()).toMatchObject({ error: "receipt_inbound_not_configured" });
      const service = app.get(ReceiptOcrService);
      await expect(service.getOrCreateReceiptAddress("test-account")).rejects.toMatchObject({
        response: { error: "receipt_inbound_not_configured" },
      });
      await expect(service.uploadDocument("test-account", { filename: "test.png", contentBase64: "" })).rejects.toMatchObject({
        response: { error: "receipt_storage_not_configured" },
      });
      await expect(service.requestExtraction("test-account", "test-document")).rejects.toMatchObject({
        response: { error: "receipt_ocr_not_configured" },
      });
    }
  } finally {
    await app.close();
    await pool.end();
  }
});

it.each(["r2", "s3"])("round-trips private documents through a loopback %s endpoint", async (driver) => {
  const objects = new Map<string, Buffer>();
  const requests: { method?: string; path?: string; authorization?: string; acl?: string | string[] }[] = [];
  const server = createServer(async (request, response) => {
    const path = new URL(request.url!, "http://127.0.0.1").pathname;
    requests.push({ method: request.method, path, authorization: request.headers.authorization, acl: request.headers["x-amz-acl"] });
    if (request.method === "PUT") {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      objects.set(path, Buffer.concat(chunks));
      response.end();
    } else if (request.method === "DELETE") {
      objects.delete(path);
      response.writeHead(204).end();
    } else {
      const data = objects.get(path);
      if (!data) {
        response.writeHead(404, { "Content-Type": "application/xml" }).end("<Error><Code>NoSuchKey</Code></Error>");
      } else {
        response.writeHead(200, { "Content-Type": "image/png", "Content-Length": data.length });
        response.end(request.method === "HEAD" ? undefined : data);
      }
    }
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    const storage = documentStorageFromEnv({
      ...storageEnv, NODE_ENV: "test", RECEIPT_STORAGE_DRIVER: driver,
      RECEIPT_S3_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    });
    const key = "accounts/test-account/documents/test-document";
    const bytes = Buffer.from("synthetic image bytes");
    await storage.put(key, bytes, "image/png");
    expect(await storage.exists(key)).toBe(true);
    expect(await storage.get(key)).toEqual(bytes);
    await storage.delete(key);
    expect(await storage.get(key)).toBeNull();
    expect(await storage.exists(key)).toBe(false);
    await expect(storage.get("../escape")).rejects.toThrow("Invalid storage key");
    expect(requests.map((entry) => entry.method)).toEqual(["PUT", "HEAD", "GET", "DELETE", "GET", "HEAD"]);
    for (const request of requests) {
      expect(request.path).toBe(`/synthetic-receipts/${key}`);
      expect(request.authorization).toMatch(/AWS4-HMAC-SHA256 .*\/auto\/s3\/aws4_request/);
      expect(request.acl).toBeUndefined();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((closed) => server.close(() => closed()));
  }
});
