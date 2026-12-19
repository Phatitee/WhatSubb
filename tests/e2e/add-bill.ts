import type { Page } from "@playwright/test";

/** Below 960px the app shows the bottom dock, whose center + button holds Add bill. */
export function isDockLayout(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) < 960;
}

/**
 * Opens the manual add-bill form. On desktop the header Add bill button opens it directly;
 * in the mobile dock the + button opens a menu first, where "Enter bill details" opens the form.
 */
export async function openManualAddBill(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Add bill" }).click();
  if (isDockLayout(page)) {
    await page.getByRole("menuitem", { name: /Enter bill details/ }).click();
  }
}
