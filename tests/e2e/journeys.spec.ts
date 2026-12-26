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
