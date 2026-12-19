import { expect, test, type Page } from "@playwright/test";

// Temporary capture for PR #12 screenshots, synthetic data only.
const SET = process.env.SHOT_SET ?? "after";
const OUT = process.env.SHOT_DIR ?? "shots";

const ACCOUNT = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ploy@example.test",
  name: "Ploy",
  emailVerified: true,
  timezone: "Asia/Bangkok",
  remindersEnabled: true,
};

function bill(id: number, name: string, amount: number, currency: "THB" | "USD", date: string, category: string, logo: string | null) {
  return {
    id: `10000000-0000-4000-8000-00000000000${id}`,
    name,
    amountInMinorUnits: amount,
    currency,
    cycle: "monthly",
    category,
    logo,
    remindersEnabled: true,
    reminderOffsets: [3],
    nextBillingDate: date,
    nextBillingDateSource: "user-confirmed",
    trialEndDate: null,
    cycleInterval: null,
    installmentsTotal: null,
    installmentsPaid: null,
    variableRecentAmounts: null,
    customDates: null,
    version: 1,
  };
}

const BILLS = [
  bill(1, "Netflix", 34900, "THB", "2026-12-20", "subscription", "si:netflix"),
  bill(2, "Spotify", 13900, "THB", "2026-12-22", "subscription", "si:spotify"),
  bill(3, "Electricity", 125000, "THB", "2026-12-24", "home_utilities", null),
  bill(4, "Notion", 1000, "USD", "2026-12-27", "subscription", "si:notion"),
];

async function mockApi(page: Page, consent: boolean) {
  await page.clock.setFixedTime(new Date("2026-12-19T03:00:00.000Z"));
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/me") return route.fulfill({ json: ACCOUNT });
    if (path === "/api/v1/subscriptions") return route.fulfill({ json: BILLS });
    if (path === "/api/v1/receipt-ocr/consent") return route.fulfill({ json: { ocrConsentAccepted: consent } });
    if (path.startsWith("/api/v1/documents")) return route.fulfill({ json: [] });
    if (path.endsWith("/payments")) return route.fulfill({ json: [] });
    if (path === "/api/v1/receipt-address") {
      return route.fulfill({
        json: {
          address: "rcpt-demo@receipts.whatsubb.local",
          active: true,
          verifiedSenderEmail: ACCOUNT.email,
          emailVerified: true,
          ocrConsentAccepted: consent,
          ocrConsentVersion: "v1-2026-12",
          createdAt: "2026-12-17T06:00:00.000Z",
          rotatedAt: null,
          disabledAt: null,
        },
      });
    }
    if (path === "/api/v1/receipts/metrics") {
      return route.fulfill({
        json: { decisionsCount: 0, confirmedCount: 0, skippedCount: 0, totalFieldsReviewed: 0, editedFieldsCount: 0, fixRate: null, byField: {} },
      });
    }
    return route.fulfill({ json: {} });
  });
}

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}

test.use({ deviceScaleFactor: 2, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test("before: develop mobile schedule", async ({ page }) => {
  test.skip(SET !== "before");
  await mockApi(page, true);
  await page.goto("/app/");
  await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeVisible();
  await settle(page);
  await page.screenshot({ path: `${OUT}/before-mobile-schedule.png` });
});

test("after: mobile dock and add menu", async ({ page }) => {
  test.skip(SET !== "after");
  await mockApi(page, true);
  const dock = page.getByRole("navigation", { name: "Mobile navigation" });
  const add = dock.getByRole("button", { name: "Add bill" });

  await page.goto("/app/");
  await expect(add).toBeEnabled();
  await settle(page);
  await page.screenshot({ path: `${OUT}/after-mobile-schedule.png` });

  await add.click();
  await expect(page.getByRole("menuitem", { name: /Scan a receipt/ })).toHaveAttribute("href", "/app/account/#receipt-inbox");
  await settle(page);
  await page.screenshot({ path: `${OUT}/after-mobile-add-menu.png` });

  await page.getByRole("menuitem", { name: /Enter bill details/ }).click();
  await expect(page.getByLabel("Bill name")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: `${OUT}/after-mobile-manual-form.png` });

  await page.goto("/app/bills/");
  await expect(add).toBeEnabled();
  await add.click();
  await page.getByRole("menuitem", { name: /Scan a receipt/ }).click();
  await expect(page).toHaveURL(/#receipt-inbox$/);
  await settle(page);
  await page.screenshot({ path: `${OUT}/after-mobile-scan-receipt-inbox.png` });
});

test("after: scan option when AI reading is off", async ({ page }) => {
  test.skip(SET !== "after");
  await mockApi(page, false);
  await page.goto("/app/bills/");
  const add = page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" });
  await expect(add).toBeEnabled();
  await add.click();
  await expect(page.getByRole("menuitem", { name: /Scan a receipt/ })).toContainText("Turn on AI reading");
  await settle(page);
  await page.screenshot({ path: `${OUT}/after-mobile-add-menu-consent-off.png` });
});

test.describe("narrow and desktop", () => {
  test.use({ viewport: { width: 320, height: 640 } });
  test("after: 320px dock", async ({ page }) => {
    test.skip(SET !== "after");
    await mockApi(page, true);
    await page.goto("/app/calendar/");
    const add = page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" });
    await expect(add).toBeEnabled();
    await add.click();
    await settle(page);
    await page.screenshot({ path: `${OUT}/after-320-add-menu.png` });
  });
});

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
  test("after: desktop header unchanged", async ({ page }) => {
    test.skip(SET !== "after");
    await mockApi(page, true);
    await page.goto("/app/");
    await expect(page.locator(".pulse-header-actions").getByRole("button", { name: "Add bill" })).toBeVisible();
    await settle(page);
    await page.screenshot({ path: `${OUT}/after-desktop-schedule.png` });
  });
});
