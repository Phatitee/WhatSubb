import { expect, test, type Page } from "@playwright/test";
import { mockApp } from "./app-fixtures";

// Synthetic mailboxes only. Nothing here reaches Google.
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Account page copy; one project is enough");
});

const MAILBOX = {
  id: "50000000-0000-4000-8000-000000000001",
  provider: "gmail",
  address: "p***@example.test",
  statusReason: null,
  syncedRangeDays: 90,
  lastSyncedAt: "2026-12-18T06:00:00.000Z",
  connectedAt: "2026-12-11T06:00:00.000Z",
  latestJob: null,
};

async function gmailServer(page: Page, body: Record<string, unknown>) {
  const state = await mockApp(page);
  await page.route("**/api/v1/email-accounts", (route) => route.fulfill({ json: body }));
  return state;
}

const section = (page: Page) => page.locator("#email-sync");

test.describe("Find subscriptions in Gmail for invited testers", () => {
  test("a generic Google denial names both likely causes, offers Try again and leaves the address clean", async ({ page }) => {
    const state = await gmailServer(page, { gmailAvailable: true, gmailTesting: true, accounts: [] });
    await page.goto("/app/account/?gmail=denied#email-sync");
    const alert = section(page).getByRole("alert");
    await expect(alert).toContainText("Google didn’t give WhatSubb access to Gmail");
    await expect(alert).toContainText("If you chose Cancel");
    await expect(alert).toContainText("may not be invited yet");
    await expect(page).toHaveURL(/\/app\/account\/#email-sync$/);
    await expect(section(page)).toContainText("Only Google accounts that have been invited can connect");
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => state.connects).toBe(1);
  });

  test("an unticked read-access box and an expired link each say what to do", async ({ page }) => {
    await gmailServer(page, { gmailAvailable: true, gmailTesting: true, accounts: [] });
    await page.goto("/app/account/?gmail=scope_missing#email-sync");
    await expect(section(page).getByRole("alert")).toContainText("tick the box that lets WhatSubb read your email");
    await page.goto("/app/account/?gmail=expired#email-sync");
    await expect(section(page).getByRole("alert")).toContainText("link expired or was already used");
    await expect(section(page).getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("a server setup problem offers no retry and the rest of Account keeps working", async ({ page }) => {
    await gmailServer(page, { gmailAvailable: true, gmailTesting: true, accounts: [] });
    await page.goto("/app/account/?gmail=setup#email-sync");
    await expect(section(page).getByRole("alert")).toContainText("isn’t set up correctly on this server");
    await expect(section(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
    await expect(page.locator("#install-whatsubb")).toBeVisible();
  });

  test("missing configuration hides Connect and explains the other ways to add bills", async ({ page }) => {
    await gmailServer(page, { gmailAvailable: false, gmailTesting: false, accounts: [] });
    await page.goto("/app/account/#email-sync");
    await expect(section(page)).toContainText("Gmail sync isn’t set up on this server yet");
    await expect(section(page).getByRole("button", { name: "Connect Gmail" })).toHaveCount(0);
    await expect(section(page)).not.toContainText("in testing");
  });

  test("access that ended after seven days shows Reconnect without a new invite", async ({ page }) => {
    const state = await gmailServer(page, {
      gmailAvailable: true,
      gmailTesting: true,
      accounts: [{ ...MAILBOX, status: "revoked", statusReason: "Gmail access has ended." }],
    });
    await page.goto("/app/account/#email-sync");
    await expect(section(page)).toContainText("Google ends access for apps in testing after seven days");
    await expect(section(page)).toContainText("you won’t need a new invite");
    await section(page).getByRole("button", { name: "Reconnect Gmail" }).first().click();
    await expect.poll(() => state.connects).toBe(1);
  });

  test("production wording leaves out tester notes", async ({ page }) => {
    await gmailServer(page, { gmailAvailable: true, gmailTesting: false, accounts: [] });
    await page.goto("/app/account/?gmail=denied#email-sync");
    await expect(section(page).getByRole("alert")).toContainText("If you meant to connect, try again.");
    await expect(section(page)).not.toContainText("invited");
  });
});

test("Gmail search results lead straight to the pending queue", async ({ page }) => {
  const state = await mockApp(page, { gmail: { available: true, connected: true } });
  await page.goto("/app/account/#email-sync");
  const gmail = page.locator("#email-sync");
  const results = gmail.getByRole("button", { name: "Open Pending Review" });
  await expect(gmail.getByRole("button", { name: "Search Gmail" })).toBeVisible();
  await expect(results).toHaveCount(0);
  state.candidate = {
    id: "example", state: "pending", serviceName: "NoteCloud", initials: "N", bulkBlockers: [], missingFields: [],
    sources: { ocr: 0, gmail: 1 }, amountInMinorUnits: 9900, currency: "THB",
    cycle: "monthly", periodCount: 1, latestPaidOn: "2026-12-05",
  };
  await gmail.getByLabel("Search range").selectOption("365");
  await gmail.getByRole("button", { name: "Search Gmail" }).click();
  await expect(gmail).toContainText("2 new to review");
  await results.click();
  const center = page.getByRole("dialog", { name: "Notification Center" });
  await expect(center.getByRole("tab", { name: /Pending Review/ })).toHaveAttribute("aria-selected", "true");
  await expect(center).toContainText("NoteCloud");
  expect(state.syncs).toEqual([{ rangeDays: 365 }]);
});
