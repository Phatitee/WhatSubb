import { expect, test, type Page } from "@playwright/test";
import { bill, mockApp } from "../tests/e2e/app-fixtures";

// Temporary capture for the install guide, + menu, Gmail and Schedule PR. Synthetic data only.
// The same steps run against develop (before) and this branch (after).
const SET = process.env.SHOT_SET ?? "after";
const OUT = process.env.SHOT_DIR ?? "shots";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const PIXEL =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const GUIDE_OFF = JSON.stringify({ snoozedUntil: null, optedOut: true, installed: false });

const BILLS = () => [
  { ...bill(1, "Netflix", 34900, "2026-12-21"), logo: "si:netflix" },
  { ...bill(2, "Spotify", 13900, "2026-12-22"), logo: "si:spotify" },
  { ...bill(3, "Electricity", 125000, "2026-12-24"), category: "home_utilities" },
  { ...bill(4, "Notion", 1000, "2026-12-27"), currency: "USD", logo: "si:notion" },
  bill(5, "Gym Plus", 99000, "2027-01-03"),
];

test.use({ timezoneId: "Asia/Bangkok" });

async function setup(page: Page, options: Parameters<typeof mockApp>[1] = {}) {
  await page.clock.setFixedTime(new Date("2026-12-20T12:00:00+07:00"));
  await page.addInitScript((value) => localStorage.setItem("whatsubb.installGuide.v1", value), GUIDE_OFF);
  return mockApp(page, { bills: BILLS(), ...options });
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(450);
  await page.screenshot({ path: `${OUT}/${SET}-${name}.png` });
}

async function shotSchedule(page: Page, name: string) {
  await page.waitForTimeout(300);
  const region = page.getByRole("region", { name: "Upcoming schedule" });
  const box = (await region.boundingBox())!;
  await page.screenshot({
    path: `${OUT}/${SET}-${name}.png`,
    clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: Math.min(box.width + 16, page.viewportSize()!.width), height: Math.min(box.height, 260) + 16 },
  });
}

for (const width of [320, 393, 1440]) {
  test.describe(`schedule ${width}`, () => {
    test.use({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
    test("header and strip", async ({ page }) => {
      await setup(page);
      await page.goto("/app/");
      const region = page.getByRole("region", { name: "Upcoming schedule" });
      await expect(region).toBeVisible();
      await region.scrollIntoViewIfNeeded();
      await shotSchedule(page, `schedule-${width}-open`);
      await region.getByRole("button", { name: "Next week" }).click();
      await shotSchedule(page, `schedule-${width}-next1`);
      await region.getByRole("button", { name: "Next week" }).click();
      await shotSchedule(page, `schedule-${width}-next2`);
      await region.getByRole("button", { name: "Today", exact: true }).click();
      await region.getByRole("button", { name: /^21 December 2026/ }).click();
      await shotSchedule(page, `schedule-${width}-select21`);
    });
  });
}

test.describe("phone + menu", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  test("open", async ({ page }) => {
    await setup(page);
    await page.goto("/app/bills/");
    await expect(page.locator(".billList article").first()).toBeVisible();
    await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" }).click();
    await shot(page, "phone-add-menu");
  });
});

async function walkGuide(page: Page, prefix: string) {
  await page.goto("/app/account/");
  await page.locator("#install-whatsubb").getByRole("button", { name: "Show me how" }).click();
  const dialog = page.getByRole("dialog", { name: "Home Screen guide" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Show me how" }).click();
  for (let step = 2; step <= 6; step++) {
    await shot(page, `${prefix}-${step}`);
    const next = dialog.getByRole("button", { name: "Next" });
    if (!(await next.count())) break;
    await next.click();
  }
}

test.describe("iPhone Safari guide", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: IPHONE });
  test("slides", async ({ page }) => {
    await setup(page);
    await walkGuide(page, "iphone-guide");
  });
});

test.describe("Android Chrome guide", () => {
  test.use({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: PIXEL });
  test("slides", async ({ page }) => {
    await setup(page);
    await walkGuide(page, "android-guide");
  });
});

test.describe("Gmail in Account", () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  test("denied and ended", async ({ page }) => {
    await setup(page);
    await page.route("**/api/v1/email-accounts", (route) =>
      route.fulfill({ json: { gmailAvailable: true, gmailTesting: true, accounts: [] } }),
    );
    await page.goto("/app/account/?gmail=denied#email-sync");
    const section = page.locator("#email-sync");
    await expect(section).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await section.screenshot({ path: `${OUT}/${SET}-gmail-denied.png` });
    await page.unroute("**/api/v1/email-accounts");
    await page.route("**/api/v1/email-accounts", (route) =>
      route.fulfill({
        json: {
          gmailAvailable: true,
          gmailTesting: true,
          accounts: [{
            id: "50000000-0000-4000-8000-000000000001", provider: "gmail", address: "p***@example.test",
            status: "revoked", statusReason: "Gmail access has ended.", syncedRangeDays: 90,
            lastSyncedAt: "2026-12-13T06:00:00.000Z", connectedAt: "2026-12-06T06:00:00.000Z", latestJob: null,
          }],
        },
      }),
    );
    // A hash-only change would not reload the page, so leave Account first.
    await page.goto("/app/bills/");
    await page.goto("/app/account/#email-sync");
    await expect(section).toContainText("Reconnect");
    await expect(section).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await section.screenshot({ path: `${OUT}/${SET}-gmail-ended.png` });
  });
});
