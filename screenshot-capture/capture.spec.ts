import { expect, test, type Page } from "@playwright/test";
import { bill, mockApp, PNG_BYTES } from "../tests/e2e/app-fixtures";

// Temporary capture for PR #18 screenshots, synthetic data only.
const SET = process.env.SHOT_SET ?? "after";
const OUT = process.env.SHOT_DIR ?? "shots";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const GUIDE_OFF = JSON.stringify({ snoozedUntil: null, optedOut: true, installed: false });

const BILLS = () => [
  { ...bill(1, "Netflix", 34900, "2026-12-20"), logo: "si:netflix" },
  { ...bill(2, "Spotify", 13900, "2026-12-22"), logo: "si:spotify" },
  { ...bill(3, "Electricity", 125000, "2026-12-24"), category: "home_utilities" },
  { ...bill(4, "Notion", 1000, "2026-12-27"), currency: "USD", logo: "si:notion" },
  bill(5, "Gym Plus", 99000, "2027-01-03"),
  bill(6, "Cloud storage", 9900, "2027-01-08"),
];

async function setup(page: Page, options: Parameters<typeof mockApp>[1] = {}, guide = false) {
  await page.clock.setFixedTime(new Date("2026-12-19T03:00:00.000Z"));
  if (!guide) {
    await page.addInitScript((value) => localStorage.setItem("whatsubb.installGuide.v1", value), GUIDE_OFF);
  }
  return mockApp(page, { bills: BILLS(), ...options });
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(450);
  await page.screenshot({ path: `${OUT}/${SET}-${name}.png` });
}

const desktop = { viewport: { width: 1440, height: 900 } };
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

test.describe("before", () => {
  test.skip(SET !== "before");

  test.describe("desktop", () => {
    test.use(desktop);
    test("inline form", async ({ page }) => {
      await setup(page);
      await page.goto("/app/");
      await expect(page.getByRole("region", { name: "Monthly average" })).toBeVisible();
      await shot(page, "desktop-schedule");
      await page.getByRole("button", { name: "Add bill" }).click();
      await expect(page.getByLabel("Bill name")).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot(page, "desktop-add-inline-form");
    });
  });

  test.describe("phone", () => {
    test.use(phone);
    test("dock menu and Account inbox", async ({ page }) => {
      await setup(page);
      await page.goto("/app/");
      await expect(page.getByRole("region", { name: "Monthly average" })).toBeVisible();
      await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" }).click();
      await shot(page, "phone-add-menu");
      await page.getByRole("menuitem", { name: /Scan a receipt/ }).click();
      await expect(page).toHaveURL(/receipt-inbox/);
      await shot(page, "phone-scan-goes-to-account");
    });
  });
});

test.describe("after", () => {
  test.skip(SET !== "after");

  test.describe("desktop", () => {
    test.use(desktop);
    test("chooser and steps", async ({ page }) => {
      await setup(page, { consent: true, readingPolls: 0, gmail: { available: true, connected: true } });
      await page.goto("/app/");
      await expect(page.getByRole("region", { name: "Monthly average" })).toBeVisible();
      await shot(page, "desktop-schedule");
      await page.getByRole("button", { name: "Add bill" }).click();
      await expect(page.getByRole("dialog", { name: "Add a bill" })).toBeVisible();
      await shot(page, "desktop-chooser");
      await page.getByRole("button", { name: /^Add manually/ }).click();
      await page.getByLabel("Bill name").fill("YouTube Premium");
      await shot(page, "desktop-manual");
      await page.getByRole("button", { name: "Back" }).click();
      await page.getByRole("button", { name: /^Scan receipt/ }).click();
      await expect(page.getByRole("button", { name: "Upload a file" })).toBeVisible();
      await shot(page, "desktop-scan");
      await page.getByLabel("Upload receipt for OCR").setInputFiles({ name: "melody-receipt.png", mimeType: "image/png", buffer: PNG_BYTES });
      await expect(page.getByRole("dialog", { name: "Review receipt" })).toBeVisible();
      await shot(page, "desktop-review");
      await page.getByRole("button", { name: "Back" }).click();
      await page.getByRole("button", { name: "Back" }).click();
      await page.getByRole("button", { name: /^Find in Gmail/ }).click();
      await expect(page.getByLabel("Search range")).toBeVisible();
      await shot(page, "desktop-gmail");
    });

    test("Account", async ({ page }) => {
      await setup(page);
      await page.goto("/app/account/");
      await expect(page.locator("#install-whatsubb")).toBeVisible();
      await page.screenshot({ path: `${OUT}/${SET}-desktop-account-full.png`, fullPage: true });
    });

    for (const width of [959, 960]) {
      test(`chooser at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await setup(page);
        await page.goto("/app/");
        await expect(page.getByRole("region", { name: "Monthly average" })).toBeVisible();
        await page.getByRole("button", { name: "Add bill" }).click();
        await expect(page.getByRole("dialog", { name: "Add a bill" })).toBeVisible();
        await shot(page, `chooser-${width}`);
      });
    }
  });

  test.describe("phone", () => {
    test.use(phone);
    test("sheet and steps", async ({ page }) => {
      await setup(page, { consent: false });
      await page.goto("/app/");
      await expect(page.getByRole("region", { name: "Monthly average" })).toBeVisible();
      await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" }).click();
      await expect(page.getByRole("dialog", { name: "Add a bill" })).toBeVisible();
      await shot(page, "phone-chooser");
      await page.getByRole("button", { name: /^Add manually/ }).click();
      await page.getByLabel("Bill name").fill("YouTube Premium");
      await shot(page, "phone-manual");
      await page.getByRole("button", { name: "Back" }).click();
      await page.getByRole("button", { name: /^Scan receipt/ }).click();
      await expect(page.getByText("Allow AI to read your receipts?")).toBeVisible();
      await shot(page, "phone-scan-consent");
      await page.getByRole("button", { name: "Allow AI reading" }).click();
      await expect(page.getByRole("button", { name: "Upload a file" })).toBeVisible();
      await shot(page, "phone-scan-capture");
    });

    test.describe("iPhone", () => {
      test.use({ userAgent: IPHONE });
      test("install guide", async ({ page }) => {
      await setup(page, {}, true);
      await page.goto("/app/");
      const guide = page.getByRole("dialog", { name: "Home Screen guide" });
      await expect(guide).toBeVisible({ timeout: 8000 });
      await shot(page, "phone-install-1");
      await guide.getByRole("button", { name: "Show me how" }).click();
      await shot(page, "phone-install-2");
      await guide.getByRole("button", { name: "Next" }).click();
      await shot(page, "phone-install-3");
      await guide.getByRole("button", { name: "Next" }).click();
      await shot(page, "phone-install-4");
      });
    });
  });
});
