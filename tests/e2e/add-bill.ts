import { expect, type Page } from "@playwright/test";

/** Below 960px the app shows the bottom dock, whose center + button holds Add bill. */
export function isDockLayout(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) < 960;
}

/** The shared Add a bill overlay. */
export function addBillDialog(page: Page) {
  return page.getByRole("dialog", { name: /Add a bill|Add manually|Edit bill|Scan receipt|Find in Gmail|Review receipt/ });
}

/** Opens the Add a bill chooser from the header button (desktop) or the dock's + (mobile). */
export async function openAddChooser(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Add bill" }).click();
  await expect(page.getByRole("dialog", { name: "Add a bill" })).toBeVisible();
}

/** Opens the manual bill form: Add bill, then "Add manually" in the chooser. */
export async function openManualAddBill(page: Page): Promise<void> {
  await openAddChooser(page);
  await page.getByRole("button", { name: /^Add manually/ }).click();
  await expect(page.getByRole("dialog", { name: "Add manually" })).toBeVisible();
}
