import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BrevoInboundAdapter,
  CloudflareEmailWorkerAdapter,
  extractEmailAddress,
  signInboundWebhook,
  stripHtmlToText,
} from "../../apps/api/src/receipts/inbound-adapter";
import {
  DeterministicFakeOcrExtractor,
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
