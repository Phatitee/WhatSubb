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

test("a temporary forwarding outage can be retried without changing OCR consent", async ({ page }) => {
  const state = await mockApp(page);
  let recovered = false;
  await page.route("**/api/v1/receipt-address", (route) => recovered
    ? route.fulfill({ json: {
        active: true, address: "demo@receipts.example.test", emailVerified: true,
        verifiedSenderEmail: "demo@example.test", ocrConsentAccepted: true,
      } })
    : route.fulfill({ status: 503, json: {} }));
  await page.goto("/app/account/#bill-import");
  const forwarding = page.getByRole("region", { name: /Receipt email forwarding/ });
  await expect(forwarding.getByRole("alert")).toContainText("Couldn’t load your forwarding address");
  recovered = true;
  await forwarding.getByRole("button", { name: "Retry" }).click();
  await expect(forwarding.getByTestId("receipt-forwarding-address")).toHaveText("demo@receipts.example.test");
  await expect(forwarding.getByRole("alert")).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test("retrying Gmail settings only reads the connection", async ({ page }) => {
  const state = await mockApp(page);
  await page.route("**/api/v1/email-accounts", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto("/app/account/#email-sync");
  const gmail = page.locator("#email-sync");
  await expect(gmail.getByRole("alert")).toContainText("Couldn’t load email sync settings");
  await expect(gmail).not.toContainText("None. When you dismiss");
  await gmail.getByRole("button", { name: "Retry" }).click();
  await expect(gmail.getByRole("button", { name: "Connect Gmail" })).toBeVisible();
  await expect(gmail.getByRole("alert")).toHaveCount(0);
  expect(state.writes).toEqual([]);
});
