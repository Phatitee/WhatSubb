import { expect, test, type Page } from "@playwright/test";
import { openAddChooser, openManualAddBill } from "./add-bill";

const ACCOUNT_A = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ploy@example.test",
  name: "Ploy",
  emailVerified: true,
  timezone: "Asia/Bangkok",
  remindersEnabled: true,
};

const FIXTURE_A_BILLS = [
  {
    id: "10000000-0000-4000-8000-000000000001",
    name: "Netflix",
    amountInMinorUnits: 34900,
    currency: "THB" as const,
    cycle: "monthly",
    category: "subscription",
    logo: "si:netflix",
    remindersEnabled: true,
    reminderOffsets: [3],
    nextBillingDate: "2026-12-17",
    nextBillingDateSource: "user-confirmed",
    trialEndDate: null,
    cycleInterval: null,
    installmentsTotal: null,
    installmentsPaid: null,
    variableRecentAmounts: null,
    customDates: null,
    version: 1,
  },
  {
    id: "10000000-0000-4000-8000-000000000002",
    name: "Spotify",
    amountInMinorUnits: 13900,
    currency: "THB" as const,
    cycle: "monthly",
    category: "subscription",
    logo: "si:spotify",
    remindersEnabled: true,
    reminderOffsets: [3],
    nextBillingDate: "2026-12-18",
    nextBillingDateSource: "user-confirmed",
    trialEndDate: null,
    cycleInterval: null,
    installmentsTotal: null,
    installmentsPaid: null,
    variableRecentAmounts: null,
    customDates: null,
    version: 1,
  },
  {
    id: "10000000-0000-4000-8000-000000000003",
    name: "Electricity",
    amountInMinorUnits: 125000,
    currency: "THB" as const,
    cycle: "monthly",
    category: "home_utilities",
    logo: null,
    remindersEnabled: true,
    reminderOffsets: [3],
    nextBillingDate: "2026-12-15",
    nextBillingDateSource: "user-confirmed",
    trialEndDate: null,
    cycleInterval: null,
    installmentsTotal: null,
    installmentsPaid: null,
    variableRecentAmounts: null,
    customDates: null,
    version: 1,
  },
  {
    id: "10000000-0000-4000-8000-000000000006",
    name: "Notion",
    amountInMinorUnits: 1000,
    currency: "USD" as const,
    cycle: "monthly",
    category: "subscription",
    logo: "si:notion",
    remindersEnabled: true,
    reminderOffsets: [3],
    nextBillingDate: "2026-12-17",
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

async function freezeDec17(page: Page) {
  await page.clock.setFixedTime(new Date("2026-12-17T03:00:00.000Z"));
}

test.describe("UX Motion, Loading, Skeletons & Hierarchy (C01, L01-L10, M01-M12)", () => {
  test("[L01, M01, M02] public landing stays usable during slow /me, preview button stays stable with +฿179, calculator reserves width", async ({
    page,
  }) => {
    await page.route("**/api/v1/me", async (route) => {
      await new Promise((r) => setTimeout(r, 800));
      await route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
    });

    await page.goto("/");
    const previewBtn = page.getByRole("button", { name: "Try adding YouTube" });
    await expect(previewBtn).toBeVisible();
    // Wait for subtle landing hero entrance (~440ms) to settle before measuring button position stability
    await page.waitForTimeout(550);
    const boxBefore = (await previewBtn.boundingBox())!;

    await previewBtn.click();
    await expect(page.getByText("฿667.00")).toBeVisible();
    await expect(page.getByText("+฿179.00", { exact: true })).toBeVisible();
    const removeBtn = page.getByRole("button", { name: "Remove YouTube" });
    const boxAfter = (await removeBtn.boundingBox())!;
    expect(Math.abs(boxAfter.y - boxBefore.y)).toBeLessThanOrEqual(2);

    // Rapid repeated add/remove never leaves stale state
    await removeBtn.click();
    await expect(page.getByText("฿488.00")).toBeVisible();
    await expect(page.getByText("+฿179.00", { exact: true })).toHaveCount(0);

    // M02: Annual calculator computes immediately without shifting input or output
    const annualInput = page.getByLabel("Try converting an annual bill");
    const output = page.locator("output.pulse-annual-output");
    const inputBoxBefore = (await annualInput.boundingBox())!;
    await annualInput.fill("2400");
    await expect(output).toContainText("฿200.00");
    await annualInput.fill("");
    await expect(output).toContainText("Enter a valid amount");
    await annualInput.fill("12000");
    await expect(output).toContainText("฿1,000.00");
    const inputBoxAfter = (await annualInput.boundingBox())!;
    expect(Math.abs(inputBoxAfter.x - inputBoxBefore.x)).toBeLessThanOrEqual(2);
  });

  test("[L02, L03, L10] fast load (<250ms) never flashes skeleton; slow load shows skeleton without fake ฿0; retry issues single request", async ({
    page,
  }) => {
    await freezeDec17(page);
    let subCalls = 0;
    let mode: "fast" | "slow" | "fail" = "fast";

    await page.route("**/api/v1/me", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ACCOUNT_A) });
    });
    await page.route("**/api/v1/subscriptions", async (route) => {
      subCalls += 1;
      if (mode === "fast") {
        await new Promise((r) => setTimeout(r, 80));
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE_A_BILLS) });
        return;
      }
      if (mode === "slow") {
        await new Promise((r) => setTimeout(r, 900));
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE_A_BILLS) });
        return;
      }
      await new Promise((r) => setTimeout(r, 120));
      await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    });

    // Track whether schedule-skeleton ever appears on fast 80ms load
    await page.addInitScript(() => {
      (window as unknown as { __sawSkeleton?: boolean }).__sawSkeleton = false;
      const obs = new MutationObserver(() => {
        if (document.querySelector('[data-testid="schedule-skeleton"]')) {
          (window as unknown as { __sawSkeleton?: boolean }).__sawSkeleton = true;
        }
      });
      window.addEventListener("DOMContentLoaded", () => {
        obs.observe(document.body, { childList: true, subtree: true });
      });
    });

    await page.goto("/app/");
    await expect(page.getByRole("region", { name: "Monthly average" })).toContainText("฿1,738.00");
    expect(await page.evaluate(() => (window as unknown as { __sawSkeleton?: boolean }).__sawSkeleton)).toBe(false);

    // Clear sessionStorage cache and test slow load (>250ms shows skeleton without fake money)
    mode = "slow";
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    const skeleton = page.getByTestId("schedule-skeleton");
    await expect(skeleton).toBeVisible();
    await expect(skeleton).not.toContainText("฿");
    await expect(skeleton).not.toContainText("$");
    await expect(page.getByRole("region", { name: "Monthly average" })).toContainText("฿1,738.00");

    // Test failed load -> single Retry button, rapid double click issues exactly one request
    mode = "fail";
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    const retryBtn = page.getByRole("button", { name: "Retry" });
    await expect(retryBtn).toBeVisible();
    const callsBeforeRetry = subCalls;
    mode = "fast";
    await retryBtn.dblclick();
    await expect(page.getByRole("region", { name: "Monthly average" })).toContainText("฿1,738.00");
    expect(subCalls - callsBeforeRetry).toBe(1);
  });

  test("[L02, L09] return visit keeps valid same-account data; session expiry hides private data immediately", async ({
    page,
  }) => {
    await freezeDec17(page);
    let expired = false;
    let delaySubs = 0;

    await page.route("**/api/v1/me", async (route) => {
      if (expired) {
        await route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ACCOUNT_A) });
    });
    await page.route("**/api/v1/subscriptions", async (route) => {
      if (delaySubs > 0) await new Promise((r) => setTimeout(r, delaySubs));
      if (expired) {
        await route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE_A_BILLS) });
    });

    await page.goto("/app/");
    await expect(page.getByRole("region", { name: "Monthly average" })).toContainText("฿1,738.00");

    // Return visit with slow background refresh keeps valid same-account data visible with Updating indicator
    delaySubs = 600;
    await page.reload();
    await expect(page.getByText("Updating…")).toBeVisible();
    await expect(page.getByRole("region", { name: "Monthly average" })).toContainText("฿1,738.00");
    await expect(page.getByText(/^Updated \d{2}:\d{2}$/)).toBeVisible();

    // Session expiry immediately hides private data and redirects to /login/?reason=expired
    expired = true;
    delaySubs = 0;
    await page.reload();
    await expect(page).toHaveURL(/\/login\//);
    await expect(page.getByText("Netflix")).toHaveCount(0);
    await expect(page.getByText("฿1,738.00")).toHaveCount(0);
  });

  test("[L04, L07, M08, M10, M11] Bills search keeps focus, clear restores all, double-tap Mark paid sends one request, Undo pauses on focus", async ({
    page,
  }) => {
    await freezeDec17(page);
    const bills = FIXTURE_A_BILLS.map((b) => ({ ...b }));
    let payRequests = 0;

    await page.route("**/api/v1/me", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ACCOUNT_A) });
    });
    await page.route("**/api/v1/subscriptions", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(bills) });
    });
    await page.route("**/api/v1/subscriptions/*/payments**", async (route) => {
      const method = route.request().method();
      if (method === "POST") {
        payRequests += 1;
        await new Promise((r) => setTimeout(r, 250));
        bills[0] = { ...bills[0], nextBillingDate: "2027-01-17", version: 2 };
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({
            idempotent: false,
            payment: {
              id: "pay-1",
              subscriptionId: bills[0].id,
              scheduledDueDate: "2026-12-17",
              paidOn: "2026-12-17",
              amountInMinorUnits: 34900,
              currency: "THB",
              createdAt: "2026-12-17T03:00:00.000Z",
            },
            subscription: bills[0],
          }),
        });
        return;
      }
      if (method === "DELETE") {
        bills[0] = { ...bills[0], nextBillingDate: "2026-12-17", version: 3 };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ subscription: bills[0] }),
        });
      }
    });

    await page.goto("/app/bills/");
    await expect(page.locator(".billList article")).toHaveCount(4);

    // M08: Search -> 0 of 4 -> Clear search and filters restores focus & rows without skeleton
    const search = page.getByLabel("Search bills");
    await search.fill("zzzz");
    await expect(page.getByText("0 of 4 recurring items")).toBeVisible();
    await expect(search).toBeFocused();
    await page.getByRole("button", { name: "Clear search and filters" }).click();
    await expect(page.locator(".billList article")).toHaveCount(4);
    await expect(search).toBeFocused();

    // L07 & M11: Rapid double click on Mark paid sends exactly 1 request; Undo restores bill
    const markBtn = page.getByRole("button", { name: "Mark Netflix paid" });
    await markBtn.dblclick();
    const toast = page.locator(".pulse-toast");
    await expect(toast).toBeVisible();
    expect(payRequests).toBe(1);

    const undoBtn = toast.getByRole("button", { name: "Undo" });
    await undoBtn.focus();
    await undoBtn.click();
    await expect(toast).toHaveCount(0);
    await expect(page.locator(".billList article").filter({ hasText: "Netflix" })).toContainText(
      "17 December 2026",
    );
  });

  test("[L05, M05, M06, M07, M09, C01] Currency switch atomic, week/forecast/calendar transitions & template autofill tint", async ({
    page,
  }) => {
    await freezeDec17(page);
    await page.route("**/api/v1/me", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ACCOUNT_A) });
    });
    await page.route("**/api/v1/subscriptions", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE_A_BILLS) });
    });

    await page.goto("/app/");
    const summary = page.getByRole("region", { name: "Monthly average" });
    await expect(summary).toContainText("฿1,738.00");

    // M05: Rapid currency toggle never mixes symbols/amounts
    await summary.getByRole("button", { name: "USD" }).click();
    await expect(summary).toContainText("$10.00");
    await expect(summary.locator(".pulse-hero-amount")).not.toContainText("฿");
    await summary.getByRole("button", { name: "THB" }).click();
    await expect(summary).toContainText("฿1,738.00");

    // C01: Non-peak forecast bar uses essential boundary color (#758774 -> rgb(117, 135, 116))
    const forecast = page.getByRole("region", { name: "12-month forecast" });
    const nonPeakBarColor = await forecast
      .locator('.pulse-f-col:not([data-peak="true"]):not([data-current="true"]) .pulse-f-bar')
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(nonPeakBarColor).toBe("rgb(117, 135, 116)");

    // M07: Focusing a forecast bar reveals its amount in the readout without hover, and persists selection
    const marchLink = forecast.locator('[data-month="2027-03-01"] a');
    await marchLink.focus();
    await expect(forecast.locator(".pulse-forecast-readout")).toContainText("March 2027");

    // M06: Week navigation handles rapid reverse without stale week
    const schedule = page.getByRole("region", { name: "Upcoming schedule" });
    await schedule.getByRole("button", { name: "Next week" }).click();
    await schedule.getByRole("button", { name: "Previous week" }).click();
    await expect(
      schedule.getByRole("group", { name: "Week days" }).getByRole("button", { name: /17 December 2026/ }),
    ).toBeVisible();

    // M09: Template chip auto-fills and briefly tints auto-filled fields
    await openManualAddBill(page);
    await page.getByRole("button", { name: "Spotify Premium" }).click();
    await expect(page.getByLabel("Bill name")).toHaveValue("Spotify Premium");
    await expect(page.getByLabel("Bill name")).toHaveClass(/pulse-field-autofilled/);
    // A changed draft asks before it is discarded
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByLabel("Bill name")).toHaveCount(0);

    // L05: Calendar keeps 7-column grid visible even while subscriptions are slow
    await page.evaluate(() => sessionStorage.clear());
    await page.route("**/api/v1/subscriptions", async (route) => {
      await new Promise((r) => setTimeout(r, 800));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE_A_BILLS) });
    });
    await page.goto("/app/calendar/");
    await expect(page.locator(".pulse-cal-grid")).toBeVisible();
    await expect(page.getByTestId("calendar-day-skeleton")).toBeVisible();
    await expect(page.getByRole("heading", { name: "December 2026", exact: true })).toBeVisible();
  });

  test("[L06, L08, M12] Account preferences remain usable while receipt inbox delays/fails; review focuses first uncertain field", async ({
    page,
  }) => {
    await freezeDec17(page);
    let failDocs = true;
    await page.route("**/api/v1/me", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ACCOUNT_A) });
    });
    await page.route("**/api/v1/subscriptions", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE_A_BILLS) });
    });
    await page.route("**/api/v1/receipt-address", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          address: "rcpt-1111@receipts.whatsubb.test",
          active: true,
          verifiedSenderEmail: ACCOUNT_A.email,
          emailVerified: true,
          ocrConsentAccepted: true,
          ocrConsentVersion: "v1-2026-12",
          createdAt: "2026-12-17T06:00:00.000Z",
          rotatedAt: null,
          disabledAt: null,
        }),
      });
    });
    await page.route("**/api/v1/receipts/metrics", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ decisionsCount: 0, confirmedCount: 0, skippedCount: 0, totalFieldsReviewed: 0, editedFieldsCount: 0, fixRate: null, byField: {} }),
      });
    });
    await page.route("**/api/v1/receipt-ocr/consent", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ocrConsentAccepted: true }) });
    });
    await page.route("**/api/v1/documents*", async (route) => {
      if (failDocs) {
        await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          {
            id: "doc-ready",
            subscriptionId: null,
            subscriptionName: null,
            inboundDeliveryId: null,
            source: "email",
            originalFilename: "melody.pdf",
            mimeType: "application/pdf",
            sizeBytes: 12000,
            sha256: "a".repeat(64),
            ocrStatus: "ready",
            ocrErrorCode: null,
            ocrErrorMessage: null,
            candidateId: "cand-1",
            candidateState: "pending",
            createdAt: "2026-12-17T06:05:00.000Z",
          },
          {
            id: "doc-failed",
            subscriptionId: null,
            subscriptionName: null,
            inboundDeliveryId: null,
            source: "email",
            originalFilename: "blurry.jpg",
            mimeType: "image/jpeg",
            sizeBytes: 4200,
            sha256: "b".repeat(64),
            ocrStatus: "failed",
            ocrErrorCode: "unreadable",
            ocrErrorMessage: "Could not read bill details.",
            candidateId: null,
            candidateState: null,
            createdAt: "2026-12-17T06:04:00.000Z",
          },
        ]),
      });
    });
    await page.route("**/api/v1/review/candidates/cand-1", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "cand-1", kind: "new", state: "pending", serviceName: "MelodyPlus", initials: "ME", billingAccount: null,
          sources: { ocr: 1, gmail: 0 }, evidenceCount: 1, periodCount: 1, amountInMinorUnits: 13900,
          previousAmountInMinorUnits: null, currency: "THB", cycle: "monthly", cycleInterval: null, cycleSource: "extracted",
          latestPaidOn: "2026-12-05", renewalDate: "2027-01-05", renewalDateSource: "estimated", trialEndDate: null,
          missingFields: [], bulkBlockers: [], match: null, decision: null, dismissReason: null, targetSubscriptionId: null, decidedAt: null,
          version: 1, createdAt: "2026-12-17T06:05:00.000Z", updatedAt: "2026-12-17T06:05:00.000Z",
          evidence: [{
            id: "src-1", sourceKind: "ocr", label: "melody.pdf", documentId: "doc-ready", emailMessageId: null,
            occurredOn: "2026-12-05", amountInMinorUnits: 13900, currency: "THB", invoiceRef: null, status: "active",
            countedAsPaymentOf: null,
            fieldsMeta: {
              name: { confidence: 0.6, evidence: "MelodyPlus", uncertain: true, uncertaintyReason: "low_confidence" },
              amountInMinorUnits: { confidence: 0.98, evidence: "139", uncertain: false, uncertaintyReason: null },
            },
          }],
        }),
      });
    });

    await page.goto("/app/account/");
    // L06: Account profile & reminders are immediately usable even when the receipt list fails
    await expect(page.getByLabel("Account timezone")).toBeEnabled();
    await openAddChooser(page);
    await page.getByRole("button", { name: /^Scan receipt/ }).click();
    const scan = page.getByRole("dialog", { name: "Scan receipt" });
    await expect(scan.getByText("Couldn’t load your earlier receipts.")).toBeVisible();

    // Retry the list -> loads ready & failed rows (L08: Retry + Enter manually on failed row)
    failDocs = false;
    await scan.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(scan.getByRole("button", { name: "Retry blurry.jpg" })).toBeVisible();
    await expect(scan.getByRole("button", { name: "Enter manually" })).toBeVisible();

    // M12: Opening Review & save automatically focuses the first uncertain field
    await scan.getByRole("button", { name: "Review & save" }).click();
    const dialog = page.getByRole("dialog", { name: "Review receipt" });
    await expect(dialog.getByLabel("Service")).toBeFocused();
  });

  test("[M03, Reduced Motion] auth step transition focuses input, accepts pasted code, and reduced motion disables shimmer", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/v1/me", async (route) => {
      await route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
    });
    await page.route("**/api/v1/auth/forgot-password", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });
    await page.route("**/api/v1/auth/verify-reset-code", async (route) => {
      await route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
    });

    await page.goto("/login/");
    await page.getByRole("button", { name: "Forgot password?" }).click();
    await expect(page.getByLabel("Email address")).toBeFocused();
    await page.getByLabel("Email address").fill("ploy@example.test");
    await page.getByRole("button", { name: "Send 6-digit code" }).click();

    const codeInput = page.getByLabel("6-digit verification code");
    await expect(codeInput).toBeFocused();
    await codeInput.fill("123 456");
    await expect(codeInput).toHaveValue("123456");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("invalid or expired");

    // Verify reduced motion disables skeleton shimmer animation
    await page.unrouteAll();
    await page.route("**/api/v1/me", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ACCOUNT_A) });
    });
    await page.route("**/api/v1/subscriptions", async (route) => {
      await new Promise((r) => setTimeout(r, 900));
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    });
    await page.goto("/app/");
    const skelBlock = page.locator('[data-testid="schedule-skeleton"] .pulse-skel').first();
    await expect(skelBlock).toBeVisible();
    const animName = await skelBlock.evaluate((el) => getComputedStyle(el).animationName);
    expect(animName).toBe("none");
  });

  test("[M04] persistent tab indicator stays pixel-aligned without unmount flicker across clicks, rapid switching, back/forward, direct loads, resize, and reduced motion", async ({
    page,
  }) => {
    await freezeDec17(page);
    await page.route("**/api/v1/me", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ACCOUNT_A) });
    });
    await page.route("**/api/v1/subscriptions", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE_A_BILLS) });
    });
    await page.route("**/api/v1/receipt-address", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          address: "rcpt-1111@receipts.whatsubb.test",
          active: true,
          verifiedSenderEmail: ACCOUNT_A.email,
          emailVerified: true,
          ocrConsentAccepted: true,
          ocrConsentVersion: "v1-2026-12",
          createdAt: "2026-12-17T06:00:00.000Z",
          rotatedAt: null,
          disabledAt: null,
        }),
      });
    });
    await page.route("**/api/v1/documents*", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    });
    await page.route("**/api/v1/receipts/metrics", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ decisionsCount: 0, confirmedCount: 0, skippedCount: 0, totalFieldsReviewed: 0, editedFieldsCount: 0, fixRate: null, byField: {} }),
      });
    });

    async function assertIndicatorAligned(navSel: string, tabSel: string) {
      await expect
        .poll(async () => {
          return page.evaluate(
            ({ nSel, tSel }) => {
              const nav = document.querySelector(nSel);
              const ind = nav?.querySelector(".pulse-nav-indicator");
              const active = nav?.querySelector(`${tSel}[aria-current="page"]`);
              if (!nav || !ind || !active) return 999;
              const ir = ind.getBoundingClientRect();
              const ar = active.getBoundingClientRect();
              return Math.max(
                Math.abs(ir.left - ar.left),
                Math.abs(ir.top - ar.top),
                Math.abs(ir.width - ar.width),
                Math.abs(ir.height - ar.height),
              );
            },
            { nSel: navSel, tSel: tabSel },
          );
        })
        .toBeLessThanOrEqual(0.6);
    }

    // 1. Direct URL load at 1440x900: no phantom slide (data-animate unset) & exact alignment
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/app/calendar/");
    await expect(page.getByRole("heading", { name: "Bill calendar" })).toBeVisible();
    await expect(page.locator(".pulse-desktop-tabs .pulse-nav-indicator")).not.toHaveAttribute("data-animate", "true");
    await assertIndicatorAligned(".pulse-desktop-tabs", ".pulse-tab");

    // Tag live DOM node to prove persistent AppShell never unmounts nav across SPA tab switches
    await page.evaluate(() => {
      (window as unknown as { __navNode?: Element | null }).__navNode =
        document.querySelector(".pulse-desktop-tabs");
    });

    // 2. Click Schedule -> Bills -> Account -> rapid click back to Schedule
    await page.locator(".pulse-desktop-tabs .pulse-tab", { hasText: "Schedule" }).click();
    await expect(page).toHaveURL(/\/app\/$/);
    await expect(page.locator(".pulse-desktop-tabs .pulse-nav-indicator")).toHaveAttribute("data-animate", "true");
    await assertIndicatorAligned(".pulse-desktop-tabs", ".pulse-tab");

    // Rapid switching ends cleanly on final selection without unmounting nav
    await page.locator(".pulse-desktop-tabs .pulse-tab", { hasText: "Bills" }).click();
    await page.locator(".pulse-desktop-tabs .pulse-tab", { hasText: "Calendar" }).click();
    await page.locator(".pulse-desktop-tabs .pulse-tab", { hasText: "Account" }).click();
    await expect(page).toHaveURL(/\/app\/account\/$/);
    await expect(page.locator('.pulse-desktop-tabs .pulse-tab[aria-current="page"]')).toHaveText("Account");
    await assertIndicatorAligned(".pulse-desktop-tabs", ".pulse-tab");

    const sameNavDom = await page.evaluate(
      () =>
        (window as unknown as { __navNode?: Element | null }).__navNode ===
        document.querySelector(".pulse-desktop-tabs"),
    );
    expect(sameNavDom).toBe(true);

    // 3. Browser Back / Forward keeps indicator synchronized
    await page.goBack();
    await expect(page).toHaveURL(/\/app\/calendar\/$/);
    await assertIndicatorAligned(".pulse-desktop-tabs", ".pulse-tab");
    await page.goForward();
    await expect(page).toHaveURL(/\/app\/account\/$/);
    await assertIndicatorAligned(".pulse-desktop-tabs", ".pulse-tab");

    // 4. Resize down to mobile 390x844 and narrow 320x640: mobile dock indicator snaps pixel-aligned
    await page.setViewportSize({ width: 390, height: 844 });
    await assertIndicatorAligned(".pulse-mobile-nav", ".pulse-mobile-tab");
    await page.locator(".pulse-mobile-nav .pulse-mobile-tab", { hasText: "Bills" }).click();
    await expect(page).toHaveURL(/\/app\/bills\/$/);
    await assertIndicatorAligned(".pulse-mobile-nav", ".pulse-mobile-tab");
    await page.setViewportSize({ width: 320, height: 640 });
    await assertIndicatorAligned(".pulse-mobile-nav", ".pulse-mobile-tab");

    // 5. Reduced motion: tab switch snaps without data-animate="true"
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator(".pulse-mobile-nav .pulse-mobile-tab", { hasText: "Schedule" }).click();
    await expect(page).toHaveURL(/\/app\/$/);
    await expect(page.locator(".pulse-mobile-nav .pulse-nav-indicator")).not.toHaveAttribute("data-animate", "true");
    await assertIndicatorAligned(".pulse-mobile-nav", ".pulse-mobile-tab");
  });

  test("[M04, L09] frame-sampling anti-flicker: tab clicks and reloads never paint a blank/flash frame or jump the center nav bar", async ({
    page,
  }) => {
    await freezeDec17(page);
    // Use realistic 60ms API latency so any missing sync-cache / loading blank frame is caught deterministically
    await page.route("**/api/v1/me", async (route) => {
      await new Promise((r) => setTimeout(r, 60));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ACCOUNT_A) });
    });
    await page.route("**/api/v1/subscriptions", async (route) => {
      await new Promise((r) => setTimeout(r, 60));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE_A_BILLS) });
    });
    await page.route("**/api/v1/receipt-address", async (route) => {
      await new Promise((r) => setTimeout(r, 40));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          address: "rcpt-1111@receipts.whatsubb.test",
          active: true,
          verifiedSenderEmail: ACCOUNT_A.email,
          emailVerified: true,
          ocrConsentAccepted: true,
          ocrConsentVersion: "v1-2026-12",
          createdAt: "2026-12-17T06:00:00.000Z",
          rotatedAt: null,
          disabledAt: null,
        }),
      });
    });
    await page.route("**/api/v1/documents*", async (route) => {
      await new Promise((r) => setTimeout(r, 40));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          {
            id: "doc-ready",
            subscriptionId: null,
            subscriptionName: null,
            inboundDeliveryId: null,
            source: "email",
            originalFilename: "melody.pdf",
            mimeType: "application/pdf",
            sizeBytes: 12000,
            sha256: "a".repeat(64),
            ocrStatus: "ready",
            ocrErrorCode: null,
            ocrErrorMessage: null,
            candidateId: "cand-1",
            candidateState: "pending",
            createdAt: "2026-12-17T06:05:00.000Z",
          },
        ]),
      });
    });
    await page.route("**/api/v1/receipts/metrics", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          decisionsCount: 0,
          confirmedCount: 0,
          skippedCount: 0,
          totalFieldsReviewed: 0,
          editedFieldsCount: 0,
          fixRate: null,
          byField: {},
        }),
      });
    });

    async function measureFramesNonCanvasPct(framesB64: string[]): Promise<number[]> {
      if (framesB64.length === 0) return [];
      const analyzer = await page.context().newPage();
      try {
        return await analyzer.evaluate(async (frames: string[]) => {
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d");
          if (!ctx) return [];
          const out: number[] = [];
          for (const b64 of frames) {
            const img = new Image();
            img.src = "data:image/png;base64," + b64;
            await img.decode();
            canvas.width = img.width;
            canvas.height = img.height;
            ctx.drawImage(img, 0, 0);
            const bandY = 72;
            const bandH = Math.max(10, img.height - 160);
            const { data } = ctx.getImageData(0, bandY, img.width, bandH);
            let total = 0;
            let nonCanvas = 0;
            for (let i = 0; i < data.length; i += 32) {
              const r = data[i];
              const g = data[i + 1];
              const b = data[i + 2];
              total++;
              const isCanvas =
                Math.abs(r - 245) <= 6 && Math.abs(g - 247) <= 6 && Math.abs(b - 244) <= 6;
              const isWhite = r >= 250 && g >= 250 && b >= 250;
              if (!isCanvas && !isWhite) nonCanvas++;
            }
            out.push(total > 0 ? (100 * nonCanvas) / total : 0);
          }
          return out;
        }, framesB64);
      } finally {
        await analyzer.close();
      }
    }

    // 1. Desktop 1440x900: load Schedule, then sample EVERY composited frame + rAF across all tab clicks
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/app/");
    await expect(page.getByRole("region", { name: "Monthly average" })).toContainText("฿1,738.00");

    // Warm Account once so return visits also test cached receipt section stability
    await page.locator(".pulse-desktop-tabs .pulse-tab", { hasText: "Account" }).click();
    await expect(page.getByTestId("receipt-forwarding-address")).toBeVisible();
    await page.locator(".pulse-desktop-tabs .pulse-tab", { hasText: "Schedule" }).click();
    await expect(page.getByRole("region", { name: "Monthly average" })).toContainText("฿1,738.00");

    // Start rAF sampler + CDP screencast across full tab cycle
    await page.evaluate(() => {
      const win = window as unknown as {
        __flickerSamples: Array<{
          mainLen: number;
          navCenterX: number | null;
          addLeft: number | null;
          addTop: number | null;
          sameAddNode: boolean;
          hasNav: boolean;
          hasUpdating: boolean;
        }>;
        __addBtnNode?: Element | null;
        __stopFlickerSampler?: boolean;
      };
      win.__addBtnNode = document.querySelector(".pulse-add-cta");
      win.__flickerSamples = [];
      win.__stopFlickerSampler = false;
      function tick() {
        const main = document.querySelector("main");
        const nav = document.querySelector(".pulse-desktop-tabs");
        const addBtn = document.querySelector(".pulse-add-cta");
        const navRect = nav?.getBoundingClientRect();
        const addRect = addBtn?.getBoundingClientRect();
        win.__flickerSamples.push({
          mainLen: (main?.innerText || "").trim().length,
          navCenterX: navRect ? navRect.left + navRect.width / 2 : null,
          addLeft: addRect ? addRect.left : null,
          addTop: addRect ? addRect.top : null,
          sameAddNode: Boolean(addBtn && addBtn === win.__addBtnNode),
          hasNav: Boolean(nav),
          hasUpdating: Boolean(document.querySelector(".pulse-updating-pill")),
        });
        if (!win.__stopFlickerSampler) requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });

    const cdp = await page.context().newCDPSession(page);
    const desktopFrames: string[] = [];
    const onDesktopFrame = async (ev: { data: string; sessionId: number }) => {
      desktopFrames.push(ev.data);
      try {
        await cdp.send("Page.screencastFrameAck", { sessionId: ev.sessionId });
      } catch {
        // ignore after stop
      }
    };
    await cdp.send("Page.enable");
    cdp.on("Page.screencastFrame", onDesktopFrame);
    await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 });

    for (const tab of ["Bills", "Calendar", "Account", "Schedule", "Bills", "Calendar", "Schedule"]) {
      await page.locator(".pulse-desktop-tabs .pulse-tab", { hasText: tab }).click();
      await page.waitForTimeout(240);
    }

    await cdp.send("Page.stopScreencast");
    const desktopSamples = await page.evaluate(() => {
      const win = window as unknown as {
        __flickerSamples: Array<{
          mainLen: number;
          navCenterX: number | null;
          addLeft: number | null;
          addTop: number | null;
          sameAddNode: boolean;
          hasNav: boolean;
          hasUpdating: boolean;
        }>;
        __stopFlickerSampler?: boolean;
      };
      win.__stopFlickerSampler = true;
      return win.__flickerSamples;
    });

    expect(desktopSamples.length).toBeGreaterThan(10);
    // Never wipe <main> to blank on any rAF frame
    expect(Math.min(...desktopSamples.map((s) => s.mainLen))).toBeGreaterThan(100);
    // Persistent header tabs never unmount and never shift horizontally across routes
    expect(desktopSamples.every((s) => s.hasNav)).toBe(true);
    const centers = desktopSamples
      .map((s) => s.navCenterX)
      .filter((x): x is number => x !== null);
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
    // Persistent Add bill button never unmounts, disappears, or moves across any tab (including Account)
    expect(desktopSamples.every((s) => s.sameAddNode)).toBe(true);
    const addLefts = desktopSamples
      .map((s) => s.addLeft)
      .filter((x): x is number => x !== null);
    const addTops = desktopSamples
      .map((s) => s.addTop)
      .filter((y): y is number => y !== null);
    expect(Math.max(...addLefts) - Math.min(...addLefts)).toBeLessThanOrEqual(1);
    expect(Math.max(...addTops) - Math.min(...addTops)).toBeLessThanOrEqual(1);
    // Fast 60ms background refresh never flashes "Updating…" pill
    expect(desktopSamples.some((s) => s.hasUpdating)).toBe(false);

    // Every single composited PNG frame during desktop tab switching must contain real painted content (never blank canvas)
    const desktopInkPcts = await measureFramesNonCanvasPct(desktopFrames);
    expect(desktopInkPcts.length).toBeGreaterThan(0);
    expect(Math.min(...desktopInkPcts)).toBeGreaterThan(2.0);

    // Clicking persistent Add bill from Account opens the add-bill form
    await page.locator(".pulse-desktop-tabs .pulse-tab", { hasText: "Account" }).click();
    await expect(page.getByRole("heading", { name: "Account & reminders" })).toBeVisible();

    // Desktop header places Add bill to the left of the Account trigger, with matching Tab order
    const desktopAddBtn = page.getByRole("button", { name: "Add bill" });
    const desktopAccountBtn = page.locator(".pulse-account-trigger");
    const desktopAddBox = (await desktopAddBtn.boundingBox())!;
    const desktopAccountBox = (await desktopAccountBtn.boundingBox())!;
    expect(desktopAddBox.x + desktopAddBox.width).toBeLessThanOrEqual(desktopAccountBox.x);
    await desktopAddBtn.focus();
    await page.keyboard.press("Tab");
    await expect(desktopAccountBtn).toBeFocused();

    // Add bill on Account opens the same overlay in place instead of leaving the page
    await desktopAddBtn.click();
    await page.getByRole("button", { name: /^Add manually/ }).click();
    await expect(page).toHaveURL(/\/app\/account\/$/);
    await expect(page.getByLabel("Bill name")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByLabel("Bill name")).toHaveCount(0);
    await page.locator(".pulse-desktop-tabs .pulse-tab", { hasText: "Schedule" }).click();
    await expect(page.getByRole("region", { name: "Monthly average" })).toContainText("฿1,738.00");

    // 2. Mobile 390x844: sample every composited frame across mobile bottom dock clicks + scroll persistence
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);

    // Below 960px the header Add bill gives way to the + button in the center of the bottom dock
    const mobileDock = page.getByRole("navigation", { name: "Mobile navigation" });
    const mobileAddBtn = mobileDock.getByRole("button", { name: "Add bill" });
    await expect(page.locator(".pulse-header-actions .pulse-add-cta")).toBeHidden();
    const mobileAddBeforeScroll = (await mobileAddBtn.boundingBox())!;
    const mobileDockBox = (await mobileDock.boundingBox())!;
    expect(mobileAddBeforeScroll.x).toBeGreaterThanOrEqual(0);
    expect(mobileAddBeforeScroll.x + mobileAddBeforeScroll.width).toBeLessThanOrEqual(390);
    expect(
      Math.abs(mobileAddBeforeScroll.x + mobileAddBeforeScroll.width / 2 - (mobileDockBox.x + mobileDockBox.width / 2)),
    ).toBeLessThanOrEqual(2);
    // Tab order follows the dock: Schedule, Bills, Add bill, Calendar, Account
    await mobileDock.getByRole("link", { name: "Bills" }).focus();
    await page.keyboard.press("Tab");
    await expect(mobileAddBtn).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(mobileDock.getByRole("link", { name: "Calendar" })).toBeFocused();
    await page.evaluate(() => window.scrollTo(0, 500));
    await page.waitForTimeout(80);
    const mobileAddAfterScroll = (await mobileAddBtn.boundingBox())!;
    // The dock + stays fixed while scrolling
    expect(Math.abs(mobileAddAfterScroll.y - mobileAddBeforeScroll.y)).toBeLessThanOrEqual(2);
    await page.evaluate(() => window.scrollTo(0, 0));

    const mobileFrames: string[] = [];
    const onMobileFrame = async (ev: { data: string; sessionId: number }) => {
      mobileFrames.push(ev.data);
      try {
        await cdp.send("Page.screencastFrameAck", { sessionId: ev.sessionId });
      } catch {
        // ignore after stop
      }
    };
    cdp.removeListener("Page.screencastFrame", onDesktopFrame);
    cdp.on("Page.screencastFrame", onMobileFrame);
    await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 });

    for (const tab of ["Bills", "Calendar", "Account", "Schedule"]) {
      await page.locator(".pulse-mobile-nav .pulse-mobile-tab", { hasText: tab }).click();
      await page.waitForTimeout(240);
    }

    await cdp.send("Page.stopScreencast");
    await cdp.detach();

    const mobileInkPcts = await measureFramesNonCanvasPct(mobileFrames);
    expect(mobileInkPcts.length).toBeGreaterThan(0);
    expect(Math.min(...mobileInkPcts)).toBeGreaterThan(2.0);

    // 3. Reload keeps persistent mobile nav chrome + Add bill button immediately visible
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator(".pulse-mobile-nav")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add bill" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Monthly average" })).toContainText("฿1,738.00");
  });

  test("Account avatar initials ignore parenthetical qualifiers and fit cleanly on desktop and mobile", async ({
    page,
  }) => {
    const demoAccount = { ...ACCOUNT_A, name: "Ploy (Demo)" };
    await page.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (path === "/api/v1/me") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(demoAccount) });
      }
      if (path === "/api/v1/subscriptions") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE_A_BILLS) });
      }
      if (path === "/api/v1/receipt-address") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            address: "rcpt-demo@receipts.whatsubb.local",
            active: true,
            verifiedSenderEmail: demoAccount.email,
            emailVerified: true,
            ocrConsentAccepted: true,
            ocrConsentVersion: "v1-2026-12",
            createdAt: "2026-12-17T06:00:00.000Z",
            rotatedAt: null,
            disabledAt: null,
          }),
        });
      }
      if (path === "/api/v1/documents") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) });
      }
      if (path === "/api/v1/receipts/metrics") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            decisionsCount: 0,
            confirmedCount: 0,
            skippedCount: 0,
            totalFieldsReviewed: 0,
            editedFieldsCount: 0,
            fixRate: null,
            byField: {},
          }),
        });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) });
    });

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto("/app/");
      const avatar = page.locator(".pulse-account-trigger .pulse-avatar");
      await expect(avatar).toBeVisible();
      await expect(avatar).toHaveText("PL");
      const fits = await avatar.evaluate((el) => el.scrollWidth <= el.clientWidth);
      expect(fits).toBe(true);
    }

    await page.goto("/app/account/");
    const profileAvatar = page.locator(".pulse-avatar-lg");
    await expect(profileAvatar).toBeVisible();
    await expect(profileAvatar).toHaveText("PL");
  });
});
