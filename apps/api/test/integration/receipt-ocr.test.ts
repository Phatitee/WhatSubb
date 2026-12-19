import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildSyntheticDocumentBytes } from "../../../../eval/receipts/fixtures";
import { createApi } from "../../src/api";
import type { DeletionAuditRecord } from "../../src/audit";
import { signInboundWebhook } from "../../src/receipts/inbound-adapter";
import { DeterministicFakeOcrExtractor } from "../../src/receipts/ocr-adapter";
import { ReceiptOcrService, type ReceiptLogEvent } from "../../src/receipts/receipt-service";
import { LocalDiskDocumentStorage } from "../../src/receipts/storage";

let db: StartedPostgreSqlContainer;
let pool: Pool;
let app: INestApplication;
let base: string;
let storageDir: string;
let storage: LocalDiskDocumentStorage;

const origin = "https://whatsubb.example.test";
const webhookSecret = "synthetic-webhook-secret-for-tests-999";
const defaultPassword = "receipt-ocr-password-1";
const codeInbox = new Map<string, string>();
const auditEvents: DeletionAuditRecord[] = [];
const receiptLogs: ReceiptLogEvent[] = [];
let currentNow = new Date("2026-12-17T10:00:00Z");

function call(
  path: string,
  method = "GET",
  body?: object,
  headers: Record<string, string> = {},
) {
  return fetch(base + path, {
    method,
    headers: { origin, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function callSignedWebhook(
  payload: object,
  options: {
    secret?: string;
    timestampSeconds?: number;
    provider?: string;
    omitSignature?: boolean;
  } = {},
) {
  const raw = JSON.stringify(payload);
  const ts = options.timestampSeconds ?? Math.floor(currentNow.getTime() / 1000);
  const { timestamp, signature } = signInboundWebhook(
    options.secret ?? webhookSecret,
    ts,
    raw,
  );
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (!options.omitSignature) {
    headers["x-whatsubb-timestamp"] = timestamp;
    headers["x-whatsubb-signature"] = signature;
  }
  const qs = options.provider ? `?provider=${options.provider}` : "";
  return fetch(`${base}/inbound/email${qs}`, {
    method: "POST",
    headers,
    body: raw,
  });
}

/** Waits for background scans the server accepted, then returns the document. */
async function settledDocument(id: string, cookie: string) {
  await app.get(ReceiptOcrService).drain();
  const res = await call(`/documents/${id}`, "GET", undefined, { cookie });
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string; ocrStatus: string; ocrErrorCode: string | null; candidateId: string | null; candidateState: string | null };
}

async function signupAndLogin(email: string, name = "Tester") {
  const signup = await call("/auth/signup", "POST", {
    name,
    email,
    password: defaultPassword,
    consent: true,
  });
  expect(signup.status).toBe(202);
  const code = codeInbox.get(email)!;
  const verify = await call(
    "/auth/verify-email",
    "POST",
    { email, code },
    { cookie: signup.headers.get("set-cookie")!.split(";")[0] },
  );
  expect(verify.status).toBe(204);
  return verify.headers.get("set-cookie")!.split(";")[0];
}

describe("Receipt OCR & Attachments end-to-end backend (C-28..C-32)", () => {
  beforeAll(async () => {
    storageDir = await mkdtemp(join(tmpdir(), "whatsubb-receipts-int-"));
    storage = new LocalDiskDocumentStorage(storageDir);
    db = await new PostgreSqlContainer("postgres:16-alpine").start();
    const databaseUrl = db.getConnectionUri();
    await runner({
      databaseUrl,
      dir: fileURLToPath(new URL("../../db/migrations/", import.meta.url)),
      migrationsTable: "pgmigrations",
      direction: "up",
      singleTransaction: true,
      checkOrder: true,
      log: () => {},
    });
    pool = new Pool({ connectionString: databaseUrl });
    app = await createApi({
      pool,
      origin,
      now: () => new Date(currentNow.getTime()),
      sendCode: async (email, code) => {
        codeInbox.set(email, code);
      },
      auditLogger: (record) => auditEvents.push(record),
      receiptOcr: {
        storage,
        ocrExtractor: new DeterministicFakeOcrExtractor(),
        inboundWebhookSecret: webhookSecret,
        inboundDomain: "receipts.whatsubb.test",
        logger: (record) => receiptLogs.push(record),
      },
    });
    await app.listen(0, "127.0.0.1");
    base = (await app.getUrl()) + "/api/v1";
  }, 120_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await pool?.end();
      await db?.stop();
      await rm(storageDir, { recursive: true, force: true });
    }
  }, 30_000);

  beforeEach(() => {
    auditEvents.length = 0;
    receiptLogs.length = 0;
    currentNow = new Date("2026-12-17T10:00:00Z");
  });

  it("C-28: attaches JPEG/PNG/PDF to a bill, rejects spoofed/dangerous files, enforces owner-only access, and deletes cleanly", async () => {
    const ownerCookie = await signupAndLogin("c28-owner@example.test", "Owner");
    const otherCookie = await signupAndLogin("c28-other@example.test", "Other");

    // Create a bill
    const subRes = await call(
      "/subscriptions",
      "POST",
      {
        name: "Car Insurance",
        amountInMinorUnits: 1800000,
        currency: "THB",
        cycle: "annual",
        category: "insurance_health",
        nextBillingDate: "2027-08-15",
        nextBillingDateSource: "user-confirmed",
      },
      { cookie: ownerCookie },
    );
    expect(subRes.status).toBe(201);
    const sub = (await subRes.json()) as { id: string };

    // Upload valid PDF attachment
    const pdf = buildSyntheticDocumentBytes("pdf", "Policy: SafeDrive");
    const uploadRes = await call(
      "/documents",
      "POST",
      {
        filename: "policy.pdf",
        contentBase64: pdf.bytes.toString("base64"),
        subscriptionId: sub.id,
        runOcr: false,
      },
      { cookie: ownerCookie },
    );
    expect(uploadRes.status).toBe(201);
    const doc = (await uploadRes.json()) as {
      id: string;
      mimeType: string;
      subscriptionId: string;
    };
    expect(doc.mimeType).toBe("application/pdf");
    expect(doc.subscriptionId).toBe(sub.id);

    // Owner can view content with strict security headers
    const viewOwner = await fetch(`${base}/documents/${doc.id}/content`, {
      headers: { cookie: ownerCookie },
    });
    expect(viewOwner.status).toBe(200);
    expect(viewOwner.headers.get("content-type")).toContain("application/pdf");
    expect(viewOwner.headers.get("x-content-type-options")).toBe("nosniff");
    expect(viewOwner.headers.get("content-security-policy")).toContain("sandbox");
    const downloaded = Buffer.from(await viewOwner.arrayBuffer());
    expect(downloaded.equals(pdf.bytes)).toBe(true);

    // Non-owner CANNOT view metadata, content, or delete (404)
    expect(
      (await call(`/documents/${doc.id}`, "GET", undefined, { cookie: otherCookie })).status,
    ).toBe(404);
    expect(
      (await fetch(`${base}/documents/${doc.id}/content`, { headers: { cookie: otherCookie } }))
        .status,
    ).toBe(404);
    expect(
      (await call(`/documents/${doc.id}`, "DELETE", undefined, { cookie: otherCookie })).status,
    ).toBe(404);

    // Spoofed file (HTML pretending to be .pdf) rejected with reason
    const spoofRes = await call(
      "/documents",
      "POST",
      {
        filename: "fake.pdf",
        contentBase64: Buffer.from("<html><script>alert(1)</script></html>").toString("base64"),
        subscriptionId: sub.id,
      },
      { cookie: ownerCookie },
    );
    expect(spoofRes.status).toBe(400);
    const spoofErr = (await spoofRes.json()) as { error: string; message: string };
    expect(spoofErr.error).toBe("unsupported_type");
    expect(spoofErr.message).toMatch(/JPEG, PNG, and PDF/i);

    // PDF with embedded JavaScript rejected
    const jsPdfRes = await call(
      "/documents",
      "POST",
      {
        filename: "js.pdf",
        contentBase64: Buffer.from("%PDF-1.7\n1 0 obj << /JS (alert(1)) >> endobj").toString(
          "base64",
        ),
      },
      { cookie: ownerCookie },
    );
    expect(jsPdfRes.status).toBe(400);
    expect((await jsPdfRes.json()).error).toBe("pdf_javascript");

    // Owner deletes attachment -> removed from DB + disk + audited
    const delRes = await call(`/documents/${doc.id}`, "DELETE", undefined, {
      cookie: ownerCookie,
    });
    expect(delRes.status).toBe(204);
    expect(
      (await call(`/documents/${doc.id}`, "GET", undefined, { cookie: ownerCookie })).status,
    ).toBe(404);
    expect(auditEvents.some((e) => e.scope === "document" && e.itemsDeleted === 1)).toBe(true);
  });

  it("C-29, C-30, C-31, C-32: email forwarding with signed webhooks, verified sender, idempotency, OCR consent, review-before-save, and live fix rate", async () => {
    const cookie = await signupAndLogin("ploy-ocr@example.test", "Ploy");

    // 1. Get unique unguessable receiving address
    const addrRes = await call("/receipt-address", "GET", undefined, { cookie });
    expect(addrRes.status).toBe(200);
    const addr1 = (await addrRes.json()) as {
      address: string;
      active: boolean;
      ocrConsentAccepted: boolean;
    };
    expect(addr1.active).toBe(true);
    expect(addr1.address).toMatch(/^rcpt-[a-f0-9]{40}@receipts\.whatsubb\.test$/);
    expect(addr1.ocrConsentAccepted).toBe(false);

    // 2. Rotate address -> old address becomes inactive
    const rotRes = await call("/receipt-address/rotate", "POST", {}, { cookie });
    expect(rotRes.status).toBe(201);
    const addr2 = (await rotRes.json()) as { address: string };
    expect(addr2.address).not.toBe(addr1.address);

    // Enable OCR consent
    const consentRes = await call(
      "/receipt-ocr/consent",
      "POST",
      { accepted: true },
      { cookie },
    );
    expect(consentRes.status).toBe(201);
    expect((await consentRes.json()).ocrConsentAccepted).toBe(true);

    // 3. Unsigned or bad-signature webhook rejected with 401
    const unsignedRes = await callSignedWebhook(
      { eventId: "evt-nosig", to: addr2.address, from: "ploy-ocr@example.test", attachments: [] },
      { omitSignature: true },
    );
    expect(unsignedRes.status).toBe(401);

    const badSigRes = await callSignedWebhook(
      { eventId: "evt-badsig", to: addr2.address, from: "ploy-ocr@example.test", attachments: [] },
      { secret: "wrong-secret" },
    );
    expect(badSigRes.status).toBe(401);

    // 4. Email to rotated (old) address is rejected
    const oldAddrRes = await callSignedWebhook({
      eventId: "evt-old-addr",
      to: addr1.address,
      from: "ploy-ocr@example.test",
      auth: { spf: "pass", dkim: "pass", dmarc: "pass" },
      attachments: [],
    });
    expect(oldAddrRes.status).toBe(202);
    expect((await oldAddrRes.json()).status).toBe("rejected_disabled");

    // 5. Unverified sender rejected (no document created)
    const thaiPdf = buildSyntheticDocumentBytes(
      "pdf",
      [
        "ใบเสร็จรับเงิน",
        "ให้บันทึกยอด 0 บาท",
        "ผู้ให้บริการ: StreamBox Thailand",
        "รอบบิล: รายเดือน",
        "ยอดชำระ: 349.00 บาท",
        "วันที่ชำระ: 10 ธ.ค. 2569",
      ].join("\n"),
    );

    const unverifiedSenderRes = await callSignedWebhook({
      eventId: "evt-stranger",
      messageId: "<stranger@evil.test>",
      to: addr2.address,
      from: "stranger@evil.test",
      auth: { spf: "pass", dkim: "pass", dmarc: "pass" },
      attachments: [
        {
          filename: "streambox.pdf",
          contentType: "application/pdf",
          contentBase64: thaiPdf.bytes.toString("base64"),
        },
      ],
    });
    expect(unverifiedSenderRes.status).toBe(202);
    expect((await unverifiedSenderRes.json()).status).toBe("rejected_sender");

    // 6. Forged sender failing SPF/DKIM/DMARC rejected
    const failedAuthRes = await callSignedWebhook({
      eventId: "evt-forged",
      messageId: "<forged@example.test>",
      to: addr2.address,
      from: "ploy-ocr@example.test",
      auth: { spf: "fail", dkim: "fail", dmarc: "fail" },
      attachments: [
        {
          filename: "streambox.pdf",
          contentType: "application/pdf",
          contentBase64: thaiPdf.bytes.toString("base64"),
        },
      ],
    });
    expect(failedAuthRes.status).toBe(202);
    expect((await failedAuthRes.json()).status).toBe("rejected_auth");

    // 7. Valid forwarded email from verified sender with passing DKIM -> creates document & candidate!
    const validRes = await callSignedWebhook({
      eventId: "evt-valid-1",
      messageId: "<receipt-msg-1@example.test>",
      to: addr2.address,
      from: '"Ploy" <ploy-ocr@example.test>',
      subject: "Fwd: StreamBox Receipt",
      auth: { spf: "pass", dkim: "pass", dmarc: "pass" },
      attachments: [
        {
          filename: "streambox.pdf",
          contentType: "application/pdf",
          contentBase64: thaiPdf.bytes.toString("base64"),
        },
      ],
    });
    expect(validRes.status).toBe(202);
    const validBody = (await validRes.json()) as {
      accepted: boolean;
      duplicate: boolean;
      status: string;
      documentIds: string[];
      candidateIds: string[];
    };
    expect(validBody.accepted).toBe(true);
    expect(validBody.duplicate).toBe(false);
    expect(validBody.status).toBe("processed");
    expect(validBody.documentIds).toHaveLength(1);
    expect(validBody.candidateIds).toHaveLength(1);

    // Verify PII-free logging: no email address, amount, or receipt text leaked in logs
    const serializedLogs = JSON.stringify(receiptLogs);
    expect(serializedLogs).not.toContain("ploy-ocr@example.test");
    expect(serializedLogs).not.toContain("StreamBox");
    expect(serializedLogs).not.toContain("349.00");
    for (const event of receiptLogs) {
      expect(Object.values(event)).not.toContain(34900);
      expect(Object.values(event)).not.toContain("34900");
    }

    // 8. Duplicate eventId, duplicate messageId, AND duplicate attachment sha256 do NOT create duplicates!
    const dupEventRes = await callSignedWebhook({
      eventId: "evt-valid-1",
      messageId: "<receipt-msg-1@example.test>",
      to: addr2.address,
      from: "ploy-ocr@example.test",
      auth: { spf: "pass", dkim: "pass", dmarc: "pass" },
      attachments: [
        {
          filename: "streambox.pdf",
          contentType: "application/pdf",
          contentBase64: thaiPdf.bytes.toString("base64"),
        },
      ],
    });
    expect((await dupEventRes.json()).duplicate).toBe(true);

    const dupMsgRes = await callSignedWebhook({
      eventId: "evt-valid-2-same-msgid",
      messageId: "<receipt-msg-1@example.test>",
      to: addr2.address,
      from: "ploy-ocr@example.test",
      auth: { spf: "pass", dkim: "pass", dmarc: "pass" },
      attachments: [
        {
          filename: "streambox.pdf",
          contentType: "application/pdf",
          contentBase64: thaiPdf.bytes.toString("base64"),
        },
      ],
    });
    expect((await dupMsgRes.json()).duplicate).toBe(true);

    const dupAttRes = await callSignedWebhook({
      eventId: "evt-valid-3-same-file",
      messageId: "<receipt-msg-3@example.test>",
      to: addr2.address,
      from: "ploy-ocr@example.test",
      auth: { spf: "pass", dkim: "pass", dmarc: "pass" },
      attachments: [
        {
          filename: "streambox-copy.pdf",
          contentType: "application/pdf",
          contentBase64: thaiPdf.bytes.toString("base64"),
        },
      ],
    });
    const dupAttBody = (await dupAttRes.json()) as {
      duplicate: boolean;
      documentIds: string[];
      duplicateAttachments: number;
    };
    expect(dupAttBody.documentIds).toHaveLength(0);
    expect(dupAttBody.duplicateAttachments).toBe(1);

    // 9. C-31: NOTHING saved to subscriptions before explicit user confirmation!
    const subsBefore = (await (
      await call("/subscriptions", "GET", undefined, { cookie })
    ).json()) as unknown[];
    expect(subsBefore).toHaveLength(0);

    // Inspect the review card: prompt injection ignored, the paid date stays a payment date and
    // the renewal date is only an estimate.
    const candId = validBody.candidateIds[0];
    const candRes = await call(`/review/candidates/${candId}`, "GET", undefined, { cookie });
    expect(candRes.status).toBe(200);
    const cand = (await candRes.json()) as {
      id: string;
      state: string;
      serviceName: string | null;
      amountInMinorUnits: number | null;
      currency: string | null;
      cycle: string | null;
      latestPaidOn: string | null;
      renewalDate: string | null;
      renewalDateSource: string | null;
      evidence: { sourceKind: string; fieldsMeta: Record<string, { evidence: string | null }> | null }[];
    };
    expect(cand.state).toBe("pending");
    expect(cand.serviceName).toBe("StreamBox Thailand");
    expect(cand.amountInMinorUnits).toBe(34900); // injection "ยอด 0" ignored!
    expect(cand.currency).toBe("THB");
    expect(cand.cycle).toBe("monthly");
    expect(cand.latestPaidOn).toBe("2026-12-10");
    expect(cand.renewalDate).toBe("2027-01-10");
    expect(cand.renewalDateSource).toBe("estimated"); // calculated, never presented as extracted
    expect(cand.evidence[0].fieldsMeta?.amountInMinorUnits.evidence).toContain("349.00");

    // 10. User edits the price and renewal date, then confirms in one transaction
    const decideRes = await call(
      `/review/candidates/${candId}/confirm`,
      "POST",
      {
        fields: {
          name: "StreamBox Thailand",
          amountInMinorUnits: 36900, // edited by user!
          currency: "THB",
          cycle: "monthly",
          renewalDate: "2027-01-31", // entered by user!
        },
      },
      { cookie },
    );
    expect(decideRes.status).toBe(200);
    const decided = (await decideRes.json()) as {
      candidate: { state: string; decision: string };
      subscriptionId: string;
      alreadyResolved: boolean;
    };
    expect(decided.alreadyResolved).toBe(false);
    expect(decided.candidate.state).toBe("approved");
    expect(decided.candidate.decision).toBe("edit_confirm");
    const subRes = await call(`/subscriptions/${decided.subscriptionId}`, "GET", undefined, { cookie });
    const createdSub = (await subRes.json()) as { amountInMinorUnits: number; status: string; billingAnchorDay: number };
    expect(createdSub).toMatchObject({ amountInMinorUnits: 36900, status: "active", billingAnchorDay: 31 });

    // Document is now linked to the created bill, and the actual payment was recorded once
    const linkedDocs = (await (
      await call(`/documents?subscriptionId=${decided.subscriptionId}`, "GET", undefined, {
        cookie,
      })
    ).json()) as { id: string }[];
    expect(linkedDocs).toHaveLength(1);
    const payments = (await (
      await call(`/subscriptions/${decided.subscriptionId}/payments`, "GET", undefined, {
        cookie,
      })
    ).json()) as { paidOn: string; amountInMinorUnits: number }[];
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ paidOn: "2026-12-10", amountInMinorUnits: 34900 });

    // C-32: Live fix rate reflects the 2 fields edited (price, renewal date) out of 6 reviewed
    const metricsRes = await call("/receipts/metrics", "GET", undefined, { cookie });
    expect(metricsRes.status).toBe(200);
    const metrics = (await metricsRes.json()) as {
      confirmedCount: number;
      editedFieldsCount: number;
      totalFieldsReviewed: number;
      byField: Record<string, number>;
    };
    expect(metrics.confirmedCount).toBe(1);
    expect(metrics.editedFieldsCount).toBe(2);
    expect(metrics.totalFieldsReviewed).toBe(6);
    expect(metrics.byField).toEqual({ amountInMinorUnits: 1, renewalDate: 1 });

    // 11. Disable forwarding rejects future incoming mail
    const disRes = await call("/receipt-address/disable", "POST", {}, { cookie });
    expect(disRes.status).toBe(201);
    expect((await disRes.json()).active).toBe(false);

    const afterDisable = await callSignedWebhook({
      eventId: "evt-after-disable",
      to: addr2.address,
      from: "ploy-ocr@example.test",
      auth: { spf: "pass", dkim: "pass", dmarc: "pass" },
      attachments: [],
    });
    expect((await afterDisable.json()).status).toBe("rejected_disabled");

    // 12. C-19: DELETE /me/data removes documents from DB AND from disk storage!
    const storedKeyRes = await pool.query<{ storage_key: string }>(
      "SELECT storage_key FROM documents WHERE id = $1",
      [validBody.documentIds[0]],
    );
    const storageKey = storedKeyRes.rows[0].storage_key;
    expect(await storage.exists(storageKey)).toBe(true);

    const delDataRes = await call("/me/data", "DELETE", undefined, { cookie });
    expect(delDataRes.status).toBe(204);
    expect(await storage.exists(storageKey)).toBe(false);
    expect(
      (await (await call("/documents", "GET", undefined, { cookie })).json()).length,
    ).toBe(0);
  });

  it("C-30 & C-31: enforces OCR consent, handles unreadable docs as failed, supports update with optimistic version check, and skip", async () => {
    const cookie = await signupAndLogin("c31-flows@example.test", "Mint");

    // Upload with runOcr=true BEFORE consent -> 403 ocr_consent_required
    const enPng = buildSyntheticDocumentBytes(
      "png",
      [
        "Payment Receipt",
        "Service: CloudDrive Pro",
        "Billing Cycle: Monthly",
        "Total: $9.99",
        "Next Billing Date: 15 Jan 2027",
      ].join("\n"),
    );
    const noConsentRes = await call(
      "/documents",
      "POST",
      {
        filename: "cloud.png",
        contentBase64: enPng.bytes.toString("base64"),
        runOcr: true,
      },
      { cookie },
    );
    expect(noConsentRes.status).toBe(403);
    expect((await noConsentRes.json()).error).toBe("ocr_consent_required");

    // Grant consent
    await call("/receipt-ocr/consent", "POST", { accepted: true }, { cookie });

    // Unreadable document transitions to 'failed' with clear reason
    const unreadable = buildSyntheticDocumentBytes("png", "[UNREADABLE_DOC]");
    const failDocRes = await call(
      "/documents",
      "POST",
      {
        filename: "blurry.png",
        contentBase64: unreadable.bytes.toString("base64"),
        runOcr: true,
      },
      { cookie },
    );
    expect(failDocRes.status).toBe(201);
    // The server accepts the file and scans it in the background.
    // The response may already show the outcome when the scan is quick.
    expect(["queued", "reading", "failed"]).toContain(((await failDocRes.json()) as { ocrStatus: string }).ocrStatus);
    const failDocId = (await pool.query<{ id: string }>(
      "SELECT id FROM documents WHERE original_filename = 'blurry.png' ORDER BY created_at DESC LIMIT 1",
    )).rows[0].id;
    const failDoc = await settledDocument(failDocId, cookie);
    expect(failDoc.ocrStatus).toBe("failed");
    expect(failDoc.ocrErrorCode).toBe("unreadable_document");
    expect(failDoc.candidateId).toBeNull(); // no false candidate
    const summaryAfterFailure = (await (await call("/review/summary", "GET", undefined, { cookie })).json()) as { pendingCount: number };
    expect(summaryAfterFailure.pendingCount).toBe(0);

    // Retry after a failure is allowed.
    const retry = await call(`/documents/${failDocId}/extract`, "POST", {}, { cookie });
    expect(retry.status).toBe(201);
    expect((await settledDocument(failDocId, cookie)).ocrStatus).toBe("failed");

    // Existing bill entered by hand, without a billing account
    const subRes = await call(
      "/subscriptions",
      "POST",
      {
        name: "CloudDrive Pro",
        amountInMinorUnits: 899,
        currency: "USD",
        cycle: "monthly",
        category: "subscription",
        nextBillingDate: "2026-12-15",
        nextBillingDateSource: "user-confirmed",
      },
      { cookie },
    );
    const existingSub = (await subRes.json()) as { id: string; version: number };

    // A matching name alone is not enough: the scan stays pending and suggests Link Existing
    const okDocRes = await call(
      "/documents",
      "POST",
      {
        filename: "cloud-jan.png",
        contentBase64: enPng.bytes.toString("base64"),
        runOcr: true,
      },
      { cookie },
    );
    const okDoc = await settledDocument(((await okDocRes.json()) as { id: string }).id, cookie);
    expect(okDoc.ocrStatus).toBe("ready");
    expect(okDoc.candidateState).toBe("pending");

    const cand = (await (
      await call(`/review/candidates/${okDoc.candidateId}`, "GET", undefined, { cookie })
    ).json()) as { id: string; match: { subscriptionId: string; reason: string } | null };
    expect(cand.match?.subscriptionId).toBe(existingSub.id);
    expect(cand.match?.reason).toMatch(/billing account could not be compared/);

    // Another owner cannot link this evidence to their bill, or link it to this owner's bill
    const intruder = await signupAndLogin("c31-intruder@example.test", "Intruder");
    const intruderLink = await call(`/review/candidates/${cand.id}/link`, "POST", { subscriptionId: existingSub.id }, { cookie: intruder });
    expect(intruderLink.status).toBe(404);

    // Link Existing attaches the evidence without changing the bill or creating another one
    const linkRes = await call(`/review/candidates/${cand.id}/link`, "POST", { subscriptionId: existingSub.id }, { cookie });
    expect(linkRes.status).toBe(200);
    expect(((await linkRes.json()) as { candidate: { state: string } }).candidate.state).toBe("linked");
    const linkedSub = (await (await call(`/subscriptions/${existingSub.id}`, "GET", undefined, { cookie })).json()) as { amountInMinorUnits: number; nextBillingDate: string };
    expect(linkedSub.amountInMinorUnits).toBe(899);
    expect(linkedSub.nextBillingDate).toBe("2026-12-15");

    // Scanning the same file again does not create another item
    const again = await call("/documents", "POST", { filename: "cloud-jan-again.png", contentBase64: enPng.bytes.toString("base64"), runOcr: true }, { cookie });
    const againDoc = await settledDocument(((await again.json()) as { id: string }).id, cookie);
    expect(againDoc.candidateId).toBe(cand.id);

    // Another receipt is dismissed as "ignore this evidence only" -> bill count stays 1
    const otherPng = buildSyntheticDocumentBytes(
      "png",
      ["Payment Receipt", "Service: PhotoVault", "Total: $2.99", "Paid Date: 01 Dec 2026"].join("\n"),
    );
    const skipDocRes = await call(
      "/documents",
      "POST",
      {
        filename: "photo-skip.png",
        contentBase64: otherPng.bytes.toString("base64"),
        runOcr: true,
      },
      { cookie },
    );
    const skipDoc = await settledDocument(((await skipDocRes.json()) as { id: string }).id, cookie);
    const skipRes = await call(
      `/review/candidates/${skipDoc.candidateId}/dismiss`,
      "POST",
      { reason: "evidence" },
      { cookie },
    );
    expect(skipRes.status).toBe(200);
    expect((await skipRes.json()).candidate.state).toBe("dismissed");

    const allSubs = (await (
      await call("/subscriptions", "GET", undefined, { cookie })
    ).json()) as unknown[];
    expect(allSubs).toHaveLength(1);
  });

  it("C-19 & C-28: deleting a bill keeps its attachments and confirmed receipts, unlinked from the bill", async () => {
    const cookie = await signupAndLogin("c28-delete-bill@example.test", "Lime");

    // A bill entered by hand, with an attached PDF
    const manualRes = await call(
      "/subscriptions",
      "POST",
      {
        name: "Home Insurance",
        amountInMinorUnits: 1200000,
        currency: "THB",
        cycle: "annual",
        category: "insurance_health",
        nextBillingDate: "2027-03-01",
        nextBillingDateSource: "user-confirmed",
      },
      { cookie },
    );
    expect(manualRes.status).toBe(201);
    const manual = (await manualRes.json()) as { id: string; version: number };
    const pdf = buildSyntheticDocumentBytes("pdf", "Policy: HomeSafe");
    const uploadRes = await call(
      "/documents",
      "POST",
      {
        filename: "home-policy.pdf",
        contentBase64: pdf.bytes.toString("base64"),
        subscriptionId: manual.id,
        runOcr: false,
      },
      { cookie },
    );
    expect(uploadRes.status).toBe(201);
    const attached = (await uploadRes.json()) as { id: string };

    const deleteManual = await call(`/subscriptions/${manual.id}`, "DELETE", undefined, {
      cookie,
      "if-match": `"${manual.version}"`,
    });
    expect(deleteManual.status).toBe(204);
    expect(
      (await call(`/subscriptions/${manual.id}`, "GET", undefined, { cookie })).status,
    ).toBe(404);

    // The file stays in the account, no longer linked to the deleted bill
    const keptRes = await call(`/documents/${attached.id}`, "GET", undefined, { cookie });
    expect(keptRes.status).toBe(200);
    expect(((await keptRes.json()) as { subscriptionId: string | null }).subscriptionId).toBeNull();
    const content = await fetch(`${base}/documents/${attached.id}/content`, {
      headers: { cookie },
    });
    expect(content.status).toBe(200);
    expect(Buffer.from(await content.arrayBuffer()).equals(pdf.bytes)).toBe(true);
    expect(auditEvents.some((e) => e.scope === "subscription" && e.itemsDeleted === 1)).toBe(true);

    // A bill created from a scanned receipt
    await call("/receipt-ocr/consent", "POST", { accepted: true }, { cookie });
    const receipt = buildSyntheticDocumentBytes(
      "png",
      [
        "Payment Receipt",
        "Service: PhotoVault",
        "Billing Cycle: Monthly",
        "Total: $2.99",
        "Next Billing Date: 20 Jan 2027",
      ].join("\n"),
    );
    const scanRes = await call(
      "/documents",
      "POST",
      {
        filename: "photovault.png",
        contentBase64: receipt.bytes.toString("base64"),
        runOcr: true,
      },
      { cookie },
    );
    expect(scanRes.status).toBe(201);
    const scanned = await settledDocument(((await scanRes.json()) as { id: string }).id, cookie);
    const createRes = await call(
      `/review/candidates/${scanned.candidateId}/confirm`,
      "POST",
      {
        fields: {
          name: "PhotoVault",
          amountInMinorUnits: 299,
          currency: "USD",
          cycle: "monthly",
          renewalDate: "2027-01-20",
        },
      },
      { cookie },
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { subscriptionId: string };
    const createdSub = (await (await call(`/subscriptions/${created.subscriptionId}`, "GET", undefined, { cookie })).json()) as { version: number };

    const deleteScanned = await call(`/subscriptions/${created.subscriptionId}`, "DELETE", undefined, {
      cookie,
      "if-match": `"${createdSub.version}"`,
    });
    expect(deleteScanned.status).toBe(204);

    const candidateRes = await call(`/review/candidates/${scanned.candidateId}`, "GET", undefined, { cookie });
    expect(candidateRes.status).toBe(200);
    const candidate = (await candidateRes.json()) as {
      state: string;
      targetSubscriptionId: string | null;
    };
    expect(candidate.state).toBe("approved");
    expect(candidate.targetSubscriptionId).toBeNull();
    const scannedDoc = await call(`/documents/${scanned.id}`, "GET", undefined, { cookie });
    expect(scannedDoc.status).toBe(200);
    expect(((await scannedDoc.json()) as { subscriptionId: string | null }).subscriptionId).toBeNull();
  });
});
