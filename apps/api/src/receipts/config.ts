import { isCi, ocrExtractorFromEnv } from "./ocr-adapter";
import type { ReceiptOcrOptions } from "./receipt-service";
import { documentStorageFromEnv, durableDocumentStorageFromEnv } from "./storage";

export function receiptOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): ReceiptOcrOptions {
  const domain = env.INBOUND_EMAIL_DOMAIN?.trim().toLowerCase();
  const secret = env.INBOUND_WEBHOOK_SECRET?.trim();
  const production = env.NODE_ENV === "production" || env.RENDER === "true";
  if (!production) {
    return {
      storage: documentStorageFromEnv(env),
      ocrExtractor: ocrExtractorFromEnv(env),
      inboundDomain: domain || undefined,
      inboundWebhookSecret: secret,
    };
  }

  const provider = env.RECEIPT_OCR_PROVIDER?.trim().toLowerCase();
  const key = provider === "openrouter" ? env.OPENROUTER_API_KEY
    : provider === "gemini" ? env.GEMINI_API_KEY : undefined;
  const configuredOcr = key?.trim() && !isCi(env) && env.NODE_ENV !== "test";
  const validDomain = domain && domain.length <= 253
    && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain);
  return {
    storage: durableDocumentStorageFromEnv(env),
    ocrExtractor: configuredOcr ? ocrExtractorFromEnv(env) : null,
    inboundDomain: validDomain && secret ? domain : null,
    inboundWebhookSecret: secret,
  };
}
