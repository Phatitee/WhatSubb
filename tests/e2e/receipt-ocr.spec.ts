import { expect, test, type Page } from "@playwright/test";
import { openAddChooser } from "./add-bill";

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

async function installMockReceiptApi(page: Page) {
  let addressSeq = 1;
  const addressState = {
    address:
      "rcpt-1111111111111111111111111111111111111111@receipts.whatsubb.test" as
        | string
        | null,
    active: true,
    verifiedSenderEmail: "ploy@example.test",
    emailVerified: true,
    ocrConsentAccepted: true,
    ocrConsentVersion: "v1-2026-12" as string | null,
    createdAt: "2026-12-17T06:00:00.000Z",
    rotatedAt: null as string | null,
    disabledAt: null as string | null,
  };

  const bills: Array<{
    id: string;
    name: string;
    amountInMinorUnits: number;
    currency: "THB" | "USD";
    cycle: string;
    category: string;
    logo: string | null;
    remindersEnabled: boolean;
    reminderOffsets: number[];
    nextBillingDate: string | null;
    nextBillingDateSource: string | null;
    trialEndDate: string | null;
    cycleInterval: number | null;
    installmentsTotal: number | null;
    installmentsPaid: number | null;
    variableRecentAmounts: number[] | null;
    customDates: null;
    version: number;
  }> = [
    {
      id: "10000000-0000-4000-8000-000000000001",
      name: "Netflix",
      amountInMinorUnits: 34900,
      currency: "THB",
      cycle: "monthly",
      category: "subscription",
      logo: null,
      remindersEnabled: true,
      reminderOffsets: [3],
      nextBillingDate: "2026-12-25",
      nextBillingDateSource: "user-confirmed",
      trialEndDate: null,
      cycleInterval: null,
      installmentsTotal: null,
      installmentsPaid: null,
      variableRecentAmounts: null,
      customDates: null,
      version: 1,
    },
  ];

  const docs: Array<{
    id: string;
    subscriptionId: string | null;
    subscriptionName: string | null;
    inboundDeliveryId: string | null;
    source: "upload" | "email";
    originalFilename: string;
    mimeType: "image/jpeg" | "image/png" | "application/pdf";
    sizeBytes: number;
    sha256: string;
    ocrStatus: "none" | "queued" | "reading" | "ready" | "failed";
    ocrErrorCode: string | null;
    ocrErrorMessage: string | null;
    candidateId: string | null;
    candidateState: "pending" | "approved" | "linked" | "dismissed" | null;
    createdAt: string;
  }> = [
    {
      id: "20000000-0000-4000-8000-000000000001",
      subscriptionId: null,
      subscriptionName: null,
      inboundDeliveryId: "30000000-0000-4000-8000-000000000001",
      source: "email",
      originalFilename: "th-melodyplus-receipt.pdf",
      mimeType: "application/pdf",
      sizeBytes: 18420,
      sha256: "a".repeat(64),
      ocrStatus: "ready",
      ocrErrorCode: null,
      ocrErrorMessage: null,
      candidateId: "40000000-0000-4000-8000-000000000001",
      candidateState: "pending",
      createdAt: "2026-12-17T06:05:00.000Z",
    },
    {
      id: "20000000-0000-4000-8000-000000000002",
      subscriptionId: null,
      subscriptionName: null,
      inboundDeliveryId: "30000000-0000-4000-8000-000000000002",
      source: "email",
      originalFilename: "scanning-invoice.png",
      mimeType: "image/png",
      sizeBytes: 9120,
      sha256: "b".repeat(64),
      ocrStatus: "reading",
      ocrErrorCode: null,
      ocrErrorMessage: null,
      candidateId: null,
      candidateState: null,
      createdAt: "2026-12-17T06:04:00.000Z",
    },
    {
      id: "20000000-0000-4000-8000-000000000003",
      subscriptionId: null,
      subscriptionName: null,
      inboundDeliveryId: "30000000-0000-4000-8000-000000000003",
      source: "email",
      originalFilename: "blurry-slip.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 6200,
      sha256: "c".repeat(64),
      ocrStatus: "failed",
      ocrErrorCode: "unreadable_document",
      ocrErrorMessage: "Could not read bill details from this file. Enter them manually.",
      candidateId: null,
      candidateState: null,
      createdAt: "2026-12-17T06:03:00.000Z",
    },
  ];

  // Synthetic review card for the scanned receipt, as /review/candidates returns it.
  const candidate = {
    id: "40000000-0000-4000-8000-000000000001",
    kind: "new" as const,
    state: "pending" as "pending" | "approved" | "linked" | "dismissed",
    serviceName: "MelodyPlus",
    initials: "ME",
    billingAccount: null,
    sources: { ocr: 1, gmail: 0 },
    evidenceCount: 1,
    periodCount: 1,
    amountInMinorUnits: 13900,
    previousAmountInMinorUnits: null,
    currency: "THB" as const,
    cycle: "monthly" as const,
    cycleInterval: null,
    cycleSource: "extracted" as const,
    latestPaidOn: "2026-12-05",
    renewalDate: "2027-01-05",
    renewalDateSource: "estimated" as const,
    trialEndDate: null,
    missingFields: [] as string[],
    bulkBlockers: [] as string[],
    match: null,
    decision: null as string | null,
    dismissReason: null,
    targetSubscriptionId: null as string | null,
    decidedAt: null,
    version: 1,
    createdAt: "2026-12-17T06:05:00.000Z",
    updatedAt: "2026-12-17T06:05:00.000Z",
    evidence: [
      {
        id: "50000000-0000-4000-8000-000000000001",
        sourceKind: "ocr" as const,
        label: "th-melodyplus-receipt.pdf",
        documentId: "20000000-0000-4000-8000-000000000001",
        emailMessageId: null,
        occurredOn: "2026-12-05",
        amountInMinorUnits: 13900,
        currency: "THB" as const,
        invoiceRef: "RCP-SYN-002",
        status: "active",
        countedAsPaymentOf: null,
        fieldsMeta: {
          name: { confidence: 0.68, evidence: "บริการ: MelodyPlus", uncertain: true, uncertaintyReason: "low_confidence" },
          amountInMinorUnits: { confidence: 0.97, evidence: "จำนวนเงิน: 139.00 บาท", uncertain: false, uncertaintyReason: null },
          paidDate: { confidence: 0.95, evidence: "วันที่จ่าย: 05 ธ.ค. 2569", uncertain: false, uncertaintyReason: null },
        },
      },
    ],
  };

  let docSeq = 10;
  let billSeq = 10;
  let confirmedCount = 0;

  await page.route("**/api/v1/me", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "11111111-1111-4111-8111-111111111111",
        email: "ploy@example.test",
        name: "Ploy",
        emailVerified: true,
        timezone: "Asia/Bangkok",
        remindersEnabled: true,
      }),
    });
  });

  await page.route("**/api/v1/subscriptions", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(bills),
    });
  });

  await page.route("**/api/v1/subscriptions/*/payments", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([]),
    });
  });

  await page.route("**/api/v1/receipt-address/rotate", async (route) => {
    addressSeq += 1;
    addressState.active = true;
    addressState.address = `rcpt-${String(addressSeq).repeat(40).slice(0, 40)}@receipts.whatsubb.test`;
    addressState.rotatedAt = "2026-12-17T06:10:00.000Z";
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify(addressState),
    });
  });

  await page.route("**/api/v1/receipt-address/disable", async (route) => {
    addressState.active = false;
    addressState.address = null;
    addressState.disabledAt = "2026-12-17T06:11:00.000Z";
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify(addressState),
    });
  });

  await page.route("**/api/v1/receipt-address/enable", async (route) => {
    addressSeq += 1;
    addressState.active = true;
    addressState.address = `rcpt-${String(addressSeq).repeat(40).slice(0, 40)}@receipts.whatsubb.test`;
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify(addressState),
    });
  });

  await page.route("**/api/v1/receipt-address", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(addressState),
    });
  });

  await page.route("**/api/v1/receipt-ocr/consent", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: addressState });
      return;
    }
    const body = route.request().postDataJSON() as { accepted: boolean };
    addressState.ocrConsentAccepted = body.accepted;
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify(addressState),
    });
  });

  await page.route("**/api/v1/receipts/metrics", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        decisionsCount: confirmedCount,
        confirmedCount,
        skippedCount: 0,
        totalFieldsReviewed: confirmedCount * 7,
        editedFieldsCount: confirmedCount,
        fixRate: confirmedCount ? 1 / 7 : null,
        byField: confirmedCount ? { amountInMinorUnits: confirmedCount } : {},
      }),
    });
  });

  await page.route("**/api/v1/documents/*/content", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: VALID_PNG_BYTES,
    });
  });

  await page.route("**/api/v1/documents/*", async (route) => {
    if (route.request().method() === "DELETE") {
      const id = route.request().url().split("/documents/")[1];
      const idx = docs.findIndex((d) => d.id === id);
      if (idx >= 0) docs.splice(idx, 1);
      await route.fulfill({ status: 204, body: "" });
      return;
    }
    await route.fulfill({ status: 404, body: "{}" });
  });

  await page.route("**/api/v1/documents*", async (route) => {
    const method = route.request().method();
    if (method === "GET") {
      const url = new URL(route.request().url());
      const subId = url.searchParams.get("subscriptionId");
      const filtered = subId ? docs.filter((d) => d.subscriptionId === subId) : docs;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(filtered),
      });
      return;
    }
    if (method === "POST") {
      const body = route.request().postDataJSON() as {
        filename: string;
        contentBase64: string;
        subscriptionId?: string;
      };
      const raw = Buffer.from(body.contentBase64, "base64");
      const isPng =
        raw.length >= 4 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47;
      if (!isPng) {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({
            error: "unsupported_type",
            message: "Only JPEG, PNG, and PDF files are supported.",
          }),
        });
        return;
      }
      docSeq += 1;
      const created = {
        id: `20000000-0000-4000-8000-0000000000${docSeq}`,
        subscriptionId: body.subscriptionId ?? null,
        subscriptionName: body.subscriptionId ? "Netflix" : null,
        inboundDeliveryId: null,
        source: "upload" as const,
        originalFilename: body.filename,
        mimeType: "image/png" as const,
        sizeBytes: raw.length,
        sha256: "d".repeat(64),
        ocrStatus: "none" as const,
        ocrErrorCode: null,
        ocrErrorMessage: null,
        candidateId: null,
        candidateState: null,
        createdAt: "2026-12-17T06:20:00.000Z",
      };
      docs.unshift(created);
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify(created),
      });
    }
  });

  await page.route("**/api/v1/review/candidates/*/confirm", async (route) => {
    const body = route.request().postDataJSON() as {
      fields: { name: string; amountInMinorUnits: number; currency: "THB" | "USD"; cycle: string; renewalDate: string | null };
    };
    billSeq += 1;
    const newBill = {
      id: `10000000-0000-4000-8000-0000000000${billSeq}`,
      name: body.fields.name,
      amountInMinorUnits: body.fields.amountInMinorUnits,
      currency: body.fields.currency,
      cycle: body.fields.cycle,
      category: "subscription",
      logo: null,
      remindersEnabled: true,
      reminderOffsets: [3],
      nextBillingDate: body.fields.renewalDate,
      nextBillingDateSource: body.fields.renewalDate ? "user-confirmed" : null,
      trialEndDate: null,
      cycleInterval: null,
      installmentsTotal: null,
      installmentsPaid: null,
      variableRecentAmounts: null,
      customDates: null,
      status: "active",
      billingAccount: null,
      version: 1,
    };
    bills.push(newBill);
    confirmedCount += 1;
    candidate.state = "approved";
    candidate.decision = "edit_confirm";
    candidate.targetSubscriptionId = newBill.id;
    docs[0].candidateState = "approved";
    docs[0].subscriptionId = newBill.id;
    docs[0].subscriptionName = newBill.name;
    await route.fulfill({ json: { candidate, alreadyResolved: false, subscriptionId: newBill.id } });
  });

  await page.route("**/api/v1/review/candidates/*/dismiss", async (route) => {
    candidate.state = "dismissed";
    docs[0].candidateState = "dismissed";
    await route.fulfill({ json: { candidate, alreadyResolved: false, subscriptionId: null } });
  });

  await page.route("**/api/v1/review/candidates/*", async (route) => {
    await route.fulfill({ json: candidate });
  });
}

test.describe("Receipt OCR & Attachments UI (C-28..C-31)", () => {
  test("keeps receipt controls visible and explains missing production setup", async ({ page }) => {
    await installMockReceiptApi(page);
    await page.route("**/api/v1/receipt-address", (route) => route.fulfill({
      status: 503,
      json: { error: "receipt_inbound_not_configured", message: "Receipt email forwarding is not configured yet." },
    }));
    await page.route("**/api/v1/receipt-ocr/consent", (route) => route.request().method() === "GET"
      ? route.fulfill({ json: { ocrConsentAccepted: false, ocrConsentVersion: null } })
      : route.fulfill({ status: 503, json: {
        error: "receipt_ocr_not_configured", message: "Receipt scanning is not configured yet.",
      } }));
    await page.route("**/api/v1/documents", (route) => route.request().method() === "POST"
      ? route.fulfill({ status: 503, json: {
        error: "receipt_storage_not_configured", message: "Receipt storage is not configured yet.",
      } }) : route.fallback());

    await page.goto("/app/account/");
    await expect(page.getByRole("heading", { name: /Receipt email forwarding/ })).toBeVisible();
    await expect(page.getByText("Receipt email forwarding is not configured yet.")).toBeVisible();
    await page.getByRole("checkbox", { name: "Allow AI OCR receipt reading" }).click();
    await expect(page.getByText("Receipt scanning is not configured yet.")).toBeVisible();

    // Asking for consent inside the scan step explains the same setup gap
    await openAddChooser(page);
    await page.getByRole("button", { name: /^Scan receipt/ }).click();
    const scan = page.getByRole("dialog", { name: "Scan receipt" });
    await scan.getByRole("button", { name: "Allow AI reading" }).click();
    await expect(scan.getByText("Receipt scanning is not configured yet.")).toBeVisible();

    // With consent on, a storage gap shows on upload
    await page.route("**/api/v1/receipt-ocr/consent", (route) => route.fulfill({ json: { ocrConsentAccepted: true } }));
    await scan.getByRole("button", { name: "Close" }).click();
    await openAddChooser(page);
    await page.getByRole("button", { name: /^Scan receipt/ }).click();
    await expect(scan.getByRole("button", { name: "Upload a file" })).toBeVisible();
    await scan.getByLabel("Upload receipt for OCR").setInputFiles({
      name: "synthetic.png", mimeType: "image/png", buffer: Buffer.from("synthetic"),
    });
    await expect(scan.getByText("Receipt storage is not configured yet.")).toBeVisible();
    await expect(scan.getByRole("alert").getByRole("button", { name: "Enter manually" })).toBeVisible();
  });

  test("Account manages forwarding, and the scan step lists receipts and opens review before save (C-29, C-30, C-31)", async ({
    page,
  }) => {
    await installMockReceiptApi(page);
    await page.goto("/app/account/");

    // C-29: Unique forwarding address shown, rotatable, disable-able
    const addressCode = page.getByTestId("receipt-forwarding-address");
    await expect(addressCode).toContainText("@receipts.whatsubb.test");
    const firstAddr = (await addressCode.textContent()) ?? "";

    await page.getByRole("button", { name: "Rotate address" }).click();
    await expect(addressCode).not.toHaveText(firstAddr);

    await page.getByRole("button", { name: "Disable forwarding" }).click();
    await expect(page.getByText("Forwarding is paused.")).toBeVisible();
    await page.getByRole("button", { name: "Enable forwarding" }).click();
    await expect(addressCode).toBeVisible();

    // Account keeps settings only: no scan action and no upload inbox
    const main = page.getByRole("main");
    await expect(main.getByRole("checkbox", { name: "Allow AI OCR receipt reading" })).toBeVisible();
    await expect(main.getByRole("button", { name: /Upload|Scan/ })).toHaveCount(0);
    await expect(main.getByRole("link", { name: /Scan/ })).toHaveCount(0);
    await expect(main.getByRole("list", { name: "Receipt inbox" })).toHaveCount(0);
    await expect(main.getByRole("heading", { name: "Install WhatSubb" })).toBeVisible();

    // The scan step lists Reading, Ready to review, and Failed receipts
    await openAddChooser(page);
    await page.getByRole("button", { name: /^Scan receipt/ }).click();
    const overlay = page.getByRole("dialog", { name: "Scan receipt" });
    const inbox = overlay.getByRole("list", { name: "Receipt inbox" });
    await expect(inbox.getByText("Ready to review")).toBeVisible();
    await expect(inbox.getByText("Reading")).toBeVisible();
    await expect(inbox.getByText("Failed")).toBeVisible();
    await expect(inbox.getByRole("button", { name: /^Retry / })).toBeVisible();

    // C-30 & C-31: Review & edit before saving, in the same review card as Pending Review
    await inbox.getByRole("button", { name: "Review & save" }).click();
    const dialog = page.getByRole("dialog", { name: "Review receipt" });
    await expect(dialog).toBeVisible();
    // Explainable confidence: the uncertain field opens for editing, says why, and quotes the text
    await expect(dialog.getByLabel("Service")).toBeFocused();
    await expect(dialog.getByText("Needs check", { exact: true })).toBeVisible();
    await expect(dialog.getByText("The scan was hard to read here.", { exact: false })).toBeVisible();
    await expect(dialog.getByText("บริการ: MelodyPlus")).toBeVisible();
    // The renewal date is calculated, so it is labelled as an estimate
    await expect(dialog.getByText(/Estimate: latest payment plus one billing cycle/)).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Open receipt" })).toHaveAttribute("href", /\/api\/v1\/documents\/.+\/content/);

    // Edit the price and confirm
    await dialog.getByLabel("Price").fill("149.00");
    await dialog.getByRole("button", { name: "Save & confirm" }).click();

    await expect(dialog).toBeHidden();
    await expect(page.getByText(/Now tracking MelodyPlus/)).toBeVisible();
    await expect(page).toHaveURL(/\/app\/account\/$/);

    await openAddChooser(page);
    await page.getByRole("button", { name: /^Scan receipt/ }).click();
    await expect(overlay.getByRole("list", { name: "Receipt inbox" }).getByText("Saved")).toBeVisible();
  });

  test("Bill detail attaches PNG, rejects unsupported file with reason, and deletes attachment (C-28)", async ({
    page,
  }) => {
    await installMockReceiptApi(page);
    await page.goto("/app/bills/");

    await page.getByRole("button", { name: /Netflix/i }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Attachments" })).toBeVisible();

    // Reject unsupported text file with clear reason
    await dialog.locator('input[aria-label="Attach document file"]').setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("plain text not supported"),
    });
    await expect(
      dialog.getByText("Only JPEG, PNG, and PDF files are supported."),
    ).toBeVisible();

    // Attach valid PNG
    await dialog.locator('input[aria-label="Attach document file"]').setInputFiles({
      name: "netflix-receipt.png",
      mimeType: "image/png",
      buffer: VALID_PNG_BYTES,
    });
    await expect(dialog.getByText("netflix-receipt.png", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("link", { name: "View" })).toHaveAttribute(
      "href",
      /\/api\/v1\/documents\/.+\/content/,
    );

    // Delete attachment
    await dialog.getByRole("button", { name: "Delete netflix-receipt.png" }).click();
    await expect(dialog.getByText("Deleted netflix-receipt.png.")).toBeVisible();
  });

  test("Account receipt forwarding, the scan step and review fit cleanly at 320px mobile width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await installMockReceiptApi(page);
    await page.goto("/app/account/");

    await expect(page.getByTestId("receipt-forwarding-address")).toBeVisible();
    const overflowAccount = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflowAccount).toBe(false);

    await openAddChooser(page);
    await page.getByRole("button", { name: /^Scan receipt/ }).click();
    await page.getByRole("button", { name: "Review & save" }).click();
    await expect(page.getByRole("dialog", { name: "Review receipt" })).toBeVisible();
    const overflowDialog = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflowDialog).toBe(false);
  });
});

test("UX-31 Add exposes consent-aware scanning in place and Bills counts only reviewable receipts", async ({ page }) => {
  await installMockReceiptApi(page);
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" && request.url().includes("/api/v1/")) writes.push(request.url());
  });
  await page.goto("/app/bills/");
  const inbox = page.getByRole("button", { name: /Receipt inbox.*1 to review/ });
  await expect(inbox).toBeVisible();
  await inbox.click();
  const scan = page.getByRole("dialog", { name: "Scan receipt" });
  await expect(scan.getByRole("list", { name: "Receipt inbox" }).getByText("Ready to review")).toBeVisible();
  await expect(page).toHaveURL(/\/app\/bills\/$/);
  await scan.getByRole("button", { name: "Close" }).click();

  // Consent on: two taps reach capture or upload
  await page.goto("/app/");
  await openAddChooser(page);
  await page.getByRole("button", { name: /^Scan receipt/ }).click();
  await expect(scan.getByRole("button", { name: "Upload a file" })).toBeVisible();

  // Consent off: the scan step asks first and offers manual entry when declined
  await page.route("**/api/v1/receipt-ocr/consent", route => route.fulfill({ json: { ocrConsentAccepted: false } }));
  await page.goto("/app/bills/");
  await openAddChooser(page);
  await page.getByRole("button", { name: /^Scan receipt/ }).click();
  await expect(scan.getByText("Allow AI to read your receipts?")).toBeVisible();
  await expect(scan.getByRole("button", { name: "Upload a file" })).toHaveCount(0);
  await scan.getByRole("button", { name: "Not now" }).click();
  await scan.locator(".pulse-scan-panel").getByRole("button", { name: "Enter manually" }).click();
  await expect(page.getByLabel("Bill name")).toBeFocused();

  // Consent unknown: scanning shows as unavailable with recovery options
  await page.route("**/api/v1/receipt-ocr/consent", route => route.fulfill({ status: 503, json: {} }));
  await page.reload();
  await openAddChooser(page);
  await page.getByRole("button", { name: /^Scan receipt/ }).click();
  await expect(scan.getByText(/Scanning is unavailable/)).toBeVisible();
  await expect(scan.getByRole("button", { name: "Try again" })).toBeVisible();
  await scan.locator(".pulse-scan-panel").getByRole("button", { name: "Enter manually" }).click();
  await expect(page.getByLabel("Bill name")).toBeFocused();
  expect(writes).toHaveLength(0);
});

test("Mobile dock + and old receipt inbox links open the same scan step", async ({ page }) => {
  await installMockReceiptApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" && request.url().includes("/api/v1/")) writes.push(request.url());
  });
  const dock = page.getByRole("navigation", { name: "Mobile navigation" });
  const add = dock.getByRole("button", { name: "Add bill" });
  const scan = page.getByRole("dialog", { name: "Scan receipt" });

  // Two taps: + then Scan receipt, on the page the user started from
  await page.goto("/app/bills/");
  await add.click();
  await page.getByRole("button", { name: /^Scan receipt/ }).click();
  await expect(scan.getByRole("button", { name: "Upload a file" })).toBeVisible();
  await expect(page).toHaveURL(/\/app\/bills\/$/);

  // The old Account inbox link opens the scan step and drops the fragment
  await page.goto("/app/account/#receipt-inbox");
  await expect(scan).toBeVisible();
  await expect(page).toHaveURL(/\/app\/account\/$/);
  await scan.getByRole("button", { name: "Close" }).click();
  await expect(scan).toHaveCount(0);

  // The consent link still goes to the setting itself
  await page.goto("/app/account/#receipt-consent");
  await expect(page.locator("#receipt-consent")).toBeFocused();
  await expect(scan).toHaveCount(0);
  expect(writes).toHaveLength(0);
});
