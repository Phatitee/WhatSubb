import { expect, test } from "@playwright/test";
import { mockApp } from "./app-fixtures";

test("categories keep deep links, history and keyboard access on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await mockApp(page, { paymentMethods: [] });
  await page.goto("/app/account/#payment-methods");
  await expect(page.locator("#payment-methods")).toBeInViewport();
  const nav = page.getByRole("navigation", { name: "Account sections" });
  await expect(nav.getByRole("link")).toHaveCount(7);
  const imports = nav.getByRole("link", { name: "Bill import" });
  await imports.focus();
  await imports.press("Enter");
  await expect(page.locator("#email-sync")).toBeInViewport();
  await expect(page.locator("#bill-import")).toBeFocused();
  await page.reload();
  await expect(page.locator("#email-sync")).toBeInViewport();
  await page.goBack();
  await expect(page).toHaveURL(/#payment-methods$/);
  await expect(page.locator("#payment-methods")).toBeInViewport();
  await nav.getByRole("link", { name: "Data and deletion" }).click();
  await expect(page.locator("#deletion-heading")).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("Account waits for an explicit range choice after Google returns", async ({ page }) => {
  const state = await mockApp(page, { gmail: { available: true, connected: true } });
  await page.goto("/app/account/?gmail=connected");
  const gmail = page.locator("#email-sync");
  await expect(gmail).toBeInViewport();
  await expect(gmail.getByRole("status")).toContainText("Choose a range");
  await gmail.getByLabel("Search range").selectOption("365");
  expect(state.syncs).toEqual([]);
  await gmail.getByRole("button", { name: "Search Gmail" }).click();
  await expect.poll(() => state.syncs).toEqual([{ rangeDays: 365 }]);
  await gmail.getByLabel("Search range").selectOption("90");
  await gmail.getByRole("button", { name: "Search Gmail" }).click();
  await expect.poll(() => state.syncs).toEqual([{ rangeDays: 365 }, { rangeDays: 90 }]);
});

test("Add a bill resumes Gmail without searching", async ({ page }) => {
  const state = await mockApp(page, { gmail: { available: true, connected: true } });
  await page.goto("/app/?addGmail=connected&rangeDays=365");
  const dialog = page.getByRole("dialog", { name: "Find in Gmail" });
  await expect(dialog.getByLabel("Search range")).toHaveValue("365");
  await expect(dialog).toContainText("Gmail connected");
  await dialog.getByLabel("Search range").selectOption("90");
  expect(state.syncs).toEqual([]);
  await dialog.getByRole("button", { name: "Search Gmail" }).click();
  await expect.poll(() => state.syncs).toEqual([{ rangeDays: 90 }]);
});

test("an older API cannot send the user into auto-search OAuth", async ({ page }) => {
  await mockApp(page);
  await page.goto("/app/account/#email-sync");
  const section = page.locator("#email-sync");
  await section.getByRole("button", { name: "Connect Gmail" }).click();
  await expect(section.getByRole("alert")).toContainText("Try again later");
  await expect(page).toHaveURL(/#email-sync$/);
});
