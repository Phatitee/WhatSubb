import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  BrevoInboundAdapter,
  CloudflareEmailWorkerAdapter,
  extractEmailAddress,
  signInboundWebhook,
  stripHtmlToText,
} from "../../apps/api/src/receipts/inbound-adapter";
import {
  DeterministicFakeOcrExtractor,
  OpenRouterOcrExtractor,
  ocrExtractorFromEnv,
} from "../../apps/api/src/receipts/ocr-adapter";
import {
  LocalDiskDocumentStorage,
  buildStorageKey,
} from "../../apps/api/src/receipts/storage";
import { buildSyntheticDocumentBytes } from "../../eval/receipts/fixtures";
import { runReceiptEvaluation } from "../../scripts/eval-receipts";

describe("Pluggable receipt storage adapter", () => {
  let tempDir: string;
  let storage: LocalDiskDocumentStorage;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "whatsubb-storage-test-"));
    storage = new LocalDiskDocumentStorage(tempDir);
  });

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("writes, reads, checks existence, and deletes files cleanly", async () => {
    const key = buildStorageKey("acct-1", "doc-1");
    const payload = Buffer.from("synthetic-content", "utf8");
    expect(await storage.exists(key)).toBe(false);
    await storage.put(key, payload, "application/pdf");
    expect(await storage.exists(key)).toBe(true);
    const read = await storage.get(key);
    expect(read?.equals(payload)).toBe(true);
    await storage.delete(key);
    expect(await storage.exists(key)).toBe(false);
    expect(await storage.get(key)).toBeNull();
  });

  it("rejects path traversal keys", async () => {
    await expect(
      storage.put("../escape.txt", Buffer.from("x"), "image/png"),
    ).rejects.toThrow(/Invalid storage key/);
  });
});

describe("OpenRouter OCR", () => {
  it.each(["image/png", "image/jpeg", "application/pdf"] as const)("sends %s with strict private routing", async (mimeType) => {
    const rawPayload = { name: { value: "Synthetic provider", confidence: 0.9, evidence: "Synthetic provider", page: 1 } };
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({
      choices: [{ message: { content: JSON.stringify(rawPayload) } }],
      usage: { prompt_tokens: 123, completion_tokens: 45 },
    }));
    const extractor = new OpenRouterOcrExtractor({ apiKey: "test-key", fetchImpl });
    const bytes = Buffer.from("synthetic input");
    const result = await extractor.extract({ documentId: "test-doc", filename: "test.pdf", bytes, mimeType });
    const [url, init] = fetchImpl.mock.calls[0];
    const body = JSON.parse(String(init?.body));
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(body.model).toBe("google/gemini-3.5-flash-lite");
    expect(body).not.toHaveProperty("temperature");
    expect(body.provider).toMatchObject({ data_collection: "deny", zdr: true, require_parameters: true });
    expect(body.response_format).toMatchObject({ type: "json_schema", json_schema: { strict: true } });
    expect(body.response_format.json_schema.schema.properties.name).toMatchObject({
      additionalProperties: false, required: ["value", "confidence", "evidence", "page"],
      properties: {
        value: { type: ["string", "null"] },
        evidence: { type: ["string", "null"] },
        page: { type: ["integer", "null"] },
      },
    });
    const data = `data:${mimeType};base64,${bytes.toString("base64")}`;
    expect(body.messages[1].content).toContainEqual(mimeType === "application/pdf"
      ? { type: "file", file: { filename: "receipt.pdf", file_data: data } }
      : { type: "image_url", image_url: { url: data } });
    if (mimeType === "application/pdf") {
      expect(body.plugins).toEqual([{ id: "file-parser", pdf: { engine: "native" } }]);
    }
    expect(result).toMatchObject({ rawPayload, inputTokens: 123, outputTokens: 45 });
  });

  it.each([
    {
      body: () => Response.json({
        error: {
          code: 404,
          message: "No endpoints found that support the requested parameters.",
          metadata: { raw: "private receipt details, test-key" },
        },
      }, { status: 404 }),
      status: 404,
      reason: "http_error",
      provider: { code: 404, message: "No endpoints found that support the requested parameters." },
      error: "OpenRouter OCR API error: HTTP 404",
    },
    {
      body: () => Response.json({
        error: { code: 429, message: "private receipt details, test-key" },
      }, { status: 429 }),
      status: 429,
      reason: "http_error",
      provider: { code: 429 },
      error: "OpenRouter OCR API error: HTTP 429",
    },
    {
      body: () => new Response("private receipt details, test-key", { status: 502 }),
      status: 502,
      reason: "http_error",
      provider: {},
      error: "OpenRouter OCR API error: HTTP 502",
    },
    {
      body: () => Response.json({
        error: { code: 503, message: "private receipt details, test-key" },
        choices: [],
      }),
      status: 200,
      reason: "empty_response",
      provider: { code: 503 },
      error: "OpenRouter OCR API returned an empty response",
    },
    {
      body: () => Response.json({ choices: [{
        message: { content: '{"partial": true}' },
        error: { code: 502, message: "Provider returned error: private receipt details, test-key" },
      }] }),
      status: 200,
      reason: "completion_error",
      provider: { code: 502, message: "Provider returned error" },
      error: "OpenRouter OCR API returned a completion error",
    },
    {
      body: () => new Response(null, { status: 204 }),
      status: 204,
      reason: "empty_response",
      provider: {},
      error: "OpenRouter OCR API returned an empty response",
    },
    {
      body: () => new Response("private receipt details, test-key"),
      status: 200,
      reason: "invalid_response_json",
      provider: {},
      error: "OpenRouter OCR API returned a non-JSON response",
    },
    {
      body: () => Response.json({ choices: [{
        message: { content: "private receipt details, test-key" },
      }] }),
      status: 200,
      reason: "invalid_content_json",
      provider: {},
      error: "OpenRouter OCR API returned non-JSON content",
    },
  ])("logs safe OpenRouter diagnostics for $status $reason", async ({ body, status, reason, provider, error }) => {
    using log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = vi.fn<typeof fetch>(async () => body());
    const extractor = new OpenRouterOcrExtractor({ apiKey: "test-key", fetchImpl });
    await expect(extractor.extract({
      documentId: "test-doc", bytes: Buffer.from("synthetic input"), mimeType: "image/png", filename: "test.png",
    })).rejects.toThrow(new Error(error));
    expect(log.mock.calls).toEqual([[JSON.stringify({
      event: "openrouter_ocr_failed", status, reason, ...provider,
    })]]);
  });
});

describe("Inbound email adapters & HMAC signature verification (C-29)", () => {
  const secret = "test-webhook-secret-1234567890";
  const now = new Date("2026-12-17T10:00:00Z");
  const nowSec = Math.floor(now.getTime() / 1000);
  const cf = new CloudflareEmailWorkerAdapter();
  const brevo = new BrevoInboundAdapter();

  it("verifies valid Cloudflare HMAC signatures and rejects tampered/expired ones", () => {
    const body = JSON.stringify({
      eventId: "cf-1",
      messageId: "<m1@example.test>",
      to: "rcpt-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@receipts.whatsubb.local",
      from: '"Ploy" <Ploy@Example.Test>',
      auth: { spf: "pass", dkim: "pass", dmarc: "pass" },
      htmlBody: "<p>Receipt<script>evil()</script><br/>Total: 349.00 THB</p>",
      attachments: [],
    });
    const raw = Buffer.from(body, "utf8");
    const { timestamp, signature } = signInboundWebhook(secret, nowSec, raw);

    expect(
      cf.verifySignature(
        raw,
        { "x-whatsubb-timestamp": timestamp, "x-whatsubb-signature": signature },
        secret,
        now,
      ),
    ).toEqual({ ok: true });

    // Tampered body fails
    expect(
      cf.verifySignature(
        Buffer.from(body + " ", "utf8"),
        { "x-whatsubb-timestamp": timestamp, "x-whatsubb-signature": signature },
        secret,
        now,
      ),
    ).toMatchObject({ ok: false });

    // Expired timestamp (>5 min) fails
    const stale = signInboundWebhook(secret, nowSec - 600, raw);
    expect(
      cf.verifySignature(
        raw,
        { "x-whatsubb-timestamp": stale.timestamp, "x-whatsubb-signature": stale.signature },
        secret,
        now,
      ),
    ).toMatchObject({ ok: false });

    const parsed = cf.parsePayload(JSON.parse(body), now);
    expect(parsed.from).toBe("ploy@example.test");
    expect(parsed.auth).toEqual({ spfPass: true, dkimPass: true, dmarcPass: true });
    expect(parsed.textBody).not.toContain("evil()");
    expect(parsed.textBody).toContain("349.00 THB");
  });

  it("parses Brevo inbound payloads and strips HTML safely", () => {
    const parsed = brevo.parsePayload(
      {
        items: [
          {
            Uuid: "brevo-evt-99",
            MessageId: "<b99@example.test>",
            To: [{ Address: "rcpt-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb@receipts.whatsubb.local" }],
            From: { Address: "User@Example.Test" },
            Subject: "Invoice",
            Headers: { "Authentication-Results": "spf=pass dkim=pass dmarc=pass" },
            RawHtmlBody: "<div><b>Netflix</b> &amp; Co</div>",
            Attachments: [],
          },
        ],
      },
      now,
    );
    expect(parsed.provider).toBe("brevo");
    expect(parsed.providerEventId).toBe("brevo-evt-99");
    expect(parsed.from).toBe("user@example.test");
    expect(parsed.textBody).toBe("Netflix & Co");
    expect(extractEmailAddress('"Test" <A@B.Test>')).toBe("a@b.test");
    expect(stripHtmlToText("<style>body{}</style><p>Hello</p>")).toBe("Hello");
  });
});

describe("OCR adapter & C-32 synthetic evaluation harness", () => {
  it("runs the full 12-document Thai & English synthetic eval set with 100% accuracy and zero hallucinations", async () => {
    const extractor = new DeterministicFakeOcrExtractor();
    const output = await runReceiptEvaluation(extractor);
    expect(output.report.totalDocuments).toBe(12);
    expect(output.report.byLanguage.th.documents).toBe(6);
    expect(output.report.byLanguage.en.documents).toBe(6);
    expect(output.report.overallAccuracy).toBe(1);
    expect(output.report.correctEmptyRate).toBe(1);
    expect(output.report.hallucinationCount).toBe(0);
  });

  it("marks low-confidence synthetic receipts and refuses real Gemini provider under NODE_ENV=test", async () => {
    const extractor = new DeterministicFakeOcrExtractor();
    const { bytes, mimeType } = buildSyntheticDocumentBytes(
      "png",
      "[LOW_CONFIDENCE]\nReceipt\nService: FuzzyBill\nTotal: 199.00 THB",
    );
    const out = await extractor.extract({
      documentId: "low-1",
      mimeType,
      bytes,
      filename: "fuzzy.png",
    });
    expect(out.rawPayload.name?.confidence).toBeLessThan(0.75);

    expect(() =>
      ocrExtractorFromEnv({
        NODE_ENV: "test",
        RECEIPT_OCR_PROVIDER: "gemini",
        GEMINI_API_KEY: "dummy-key",
      }),
    ).toThrow(/cannot be called when NODE_ENV=test/);
  });

  it("refuses the live provider in CI even when credentials are present", () => {
    expect(() => ocrExtractorFromEnv({
      CI: "true",
      NODE_ENV: "production",
      RECEIPT_OCR_PROVIDER: "gemini",
      GEMINI_API_KEY: "dummy-key",
    })).toThrow(/cannot be called in CI/);
  });
});
