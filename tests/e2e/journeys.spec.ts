import { expect, test } from "@playwright/test";
import { mockApp, OWNER } from "./app-fixtures";
import { openManualAddBill } from "./add-bill";

for (const enabled of [true, false]) {
  test(`C-20 dated save explains the reminder when account reminders are ${enabled ? "on" : "off"}`, async ({ page }) => {
    await mockApp(page);
    await page.route("**/api/v1/me", route => route.fulfill({ json: { ...OWNER, remindersEnabled: enabled } }));
    await page.goto("/app/");
    await openManualAddBill(page);
    await page.getByLabel("Bill name").fill("Internet");
    await page.getByLabel("Amount per bill").fill("599");
    await page.getByLabel("Next billing date").fill("2099-01-05");
    await page.getByRole("button", { name: "Save bill" }).click();
    const result = page.locator(".pulse-save-result");
    await expect(result).toContainText("Internet added");
    if (enabled) {
      await expect(result).toContainText("Reminder · 3 days before");
    } else {
      await expect(result).not.toContainText("3 days before");
      await expect(result.getByRole("link", { name: /Account reminders paused/ })).toHaveAttribute("href", "/app/account/#notifications");
    }
  });
}

test("C-17 scrolling updates the current Account location without adding history", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 840 });
  await mockApp(page, { paymentMethods: [] });
  await page.goto("/app/account/#money");
  const current = page.locator('.pulse-settings-nav [aria-current="location"]');
  await expect(current).toHaveAttribute("href", "#money");
  await page.locator("#bill-import").evaluate(el => el.scrollIntoView({ behavior: "instant" }));
  await expect(current).toHaveAttribute("href", "#bill-import");
  await expect(page).toHaveURL(/#money$/);
  await page.locator('.pulse-settings-nav [href="#installation"]').press("Enter");
  await expect(current).toHaveAttribute("href", "#installation");
  await page.goBack();
  await expect(current).toHaveAttribute("href", "#money");
});

test("C-01 the manual name example fits the field at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await mockApp(page);
  await page.goto("/app/");
  await openManualAddBill(page);
  const space = await page.getByLabel("Bill name").evaluate((input: HTMLInputElement) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    const style = getComputedStyle(input);
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - ctx.measureText(input.placeholder).width;
  });
  expect(space).toBeGreaterThan(16);
});

test("O-07 all Feed filters are reachable without swiping at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await mockApp(page);
  await page.goto("/app/feed/");
  const filters = page.locator(".pulse-feed-filters");
  await expect(filters.getByRole("button")).toHaveCount(5);
  expect(await filters.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  const tips = filters.getByRole("button", { name: "Tips" });
  await tips.press("Enter");
  await expect(tips).toHaveAttribute("aria-pressed", "true");
});

test("TRK-08 tab labels have breathing room at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await mockApp(page);
  await page.route("**/api/v1/review/summary", async route => {
    await route.fulfill({ json: { pendingCount: 10, unreadNotifications: 0, unconfirmedMonthlyEstimates: [],
      processing: { ocrRunning: 0, ocrFailed: 0, emailSyncRunning: 0, emailSyncFailed: 0 } } });
  });
  await page.goto("/app/?action=review");
  const tabs = page.locator(".pulse-center-tab");
  await expect(tabs).toHaveCount(2);
  await expect(tabs.first()).toContainText("(10)");
  for (const tab of await tabs.all()) {
    const inset = await tab.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      // Keep the count with its label at the standard text size.
      if (range.getClientRects().length !== 1) return 0;
      const box = el.getBoundingClientRect();
      const text = range.getBoundingClientRect();
      return Math.min(text.left - box.left, box.right - text.right);
    });
    expect(inset).toBeGreaterThanOrEqual(10);
  }
});
