import { expect, test, type Page } from "@playwright/test";
import { settled } from "./add-bill";

const ACCOUNT = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ploy@example.test",
  name: "Ploy",
  emailVerified: true,
  timezone: "Asia/Bangkok",
  remindersEnabled: true,
};

async function mockSignedIn(page: Page) {
  await page.route("**/api/v1/me", route => route.fulfill({ json: ACCOUNT }));
  await page.route("**/api/v1/subscriptions", route => route.fulfill({ json: [] }));
  await page.route("**/api/v1/documents*", route => route.fulfill({ json: [] }));
  await page.route("**/api/v1/receipt-ocr/consent", route => route.fulfill({ json: { ocrConsentAccepted: true } }));
}

const TABS = ["Schedule", "Bills", "Calendar", "Account"];

test.describe("Mobile dock with icon tabs and a center Add bill button", () => {
  test("shows four icon-only tabs and a centered + inside 320px", async ({ page }) => {
    await mockSignedIn(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/app/bills/");
    const dock = page.getByRole("navigation", { name: "Mobile navigation" });
    const add = dock.getByRole("button", { name: "Add bill" });
    await expect(add).toBeEnabled();

    // Each tab keeps its name for screen readers but shows only an icon
    for (const name of TABS) {
      const tab = dock.getByRole("link", { name });
      await expect(tab).toBeVisible();
      await expect(tab.locator("svg")).toHaveCount(1);
      const label = await tab.locator(".pulse-mobile-tab-label").boundingBox();
      expect(label!.width).toBeLessThanOrEqual(1);
    }
    await expect(dock.getByRole("link", { name: "Bills" })).toHaveAttribute("aria-current", "page");

    // The + sits between Bills and Calendar, centered in the dock, and the header Add bill is gone
    const dockBox = (await dock.boundingBox())!;
    const addBox = (await add.boundingBox())!;
    const billsBox = (await dock.getByRole("link", { name: "Bills" }).boundingBox())!;
    const calendarBox = (await dock.getByRole("link", { name: "Calendar" }).boundingBox())!;
    expect(Math.abs(addBox.x + addBox.width / 2 - (dockBox.x + dockBox.width / 2))).toBeLessThanOrEqual(2);
    expect(billsBox.x + billsBox.width).toBeLessThanOrEqual(addBox.x);
    expect(addBox.x + addBox.width).toBeLessThanOrEqual(calendarBox.x);
    expect(addBox.width).toBeGreaterThanOrEqual(44);
    await expect(page.locator(".pulse-header-actions .pulse-add-cta")).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

    // Icon tabs still navigate
    await dock.getByRole("link", { name: "Calendar" }).click();
    await expect(page).toHaveURL(/\/app\/calendar\/$/);
    await expect(dock.getByRole("link", { name: "Calendar" })).toHaveAttribute("aria-current", "page");
  });

  test("+ opens the Add a bill sheet, which Escape and Close dismiss and a tab switch never leaves behind", async ({ page }) => {
    await mockSignedIn(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/app/bills/");
    const dock = page.getByRole("navigation", { name: "Mobile navigation" });
    const add = dock.getByRole("button", { name: "Add bill" });
    const sheet = page.getByRole("dialog", { name: "Add a bill" });

    await expect(add).toHaveAttribute("aria-haspopup", "dialog");
    await add.click();
    await expect(sheet).toBeVisible();
    await settled(sheet);
    await expect(sheet.getByRole("button")).toHaveText([
      "",
      /Add manually.*Enter your bill details\./,
      /Scan receipt.*Take a photo or upload a receipt\./,
      /Find in Gmail.*Find recurring bills in your inbox\./,
    ]);
    await expect(sheet.getByRole("button", { name: "Back" })).toHaveCount(0);
    // A compact sheet from the bottom edge, drawn over the dock
    const box = (await sheet.boundingBox())!;
    expect(Math.round(box.y + box.height)).toBe(844);
    expect(box.height).toBeLessThan(844 * 0.75);
    expect(box.x).toBe(0);
    expect(Math.round(box.width)).toBe(await page.evaluate(() => document.documentElement.clientWidth));

    // Keyboard: focus starts on the first row, Escape closes and returns focus to +
    await expect(sheet.getByRole("button", { name: /^Add manually/ })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(add).toBeFocused();

    // Close works too
    await add.click();
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toHaveCount(0);

    // Tabs stay where they were and still navigate after the sheet closes
    await dock.getByRole("link", { name: "Calendar" }).click();
    await expect(page).toHaveURL(/\/app\/calendar\/$/);
    await expect(sheet).toHaveCount(0);
  });

  test("Add manually opens a full-screen step; Back keeps the draft and Cancel returns focus to +", async ({ page }) => {
    await mockSignedIn(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/app/bills/");
    const add = page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" });
    await add.click();
    await page.getByRole("button", { name: /^Add manually/ }).click();
    const step = page.getByRole("dialog", { name: "Add manually" });
    await expect(step).toBeVisible();
    await settled(step);
    const box = (await step.boundingBox())!;
    expect(Math.round(box.y)).toBe(0);
    expect(Math.round(box.height)).toBe(844);
    await expect(step.getByRole("button", { name: "Back" })).toBeVisible();
    await expect(step.getByRole("button", { name: "Close" })).toBeVisible();
    await expect(page.getByLabel("Bill name")).toBeFocused();
    await page.getByLabel("Bill name").fill("Draft bill");

    await step.getByRole("button", { name: "Back" }).click();
    await expect(page.getByRole("dialog", { name: "Add a bill" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Add manually/ })).toContainText("Continue your draft.");
    await page.getByRole("button", { name: /^Add manually/ }).click();
    await expect(page.getByLabel("Bill name")).toHaveValue("Draft bill");

    // Save stays reachable in the sticky footer
    await expect(page.getByRole("button", { name: "Save bill" })).toBeInViewport();

    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByLabel("Bill name")).toHaveCount(0);
    await expect(add).toBeFocused();
  });

  test("desktop keeps the header Add bill button, hides the dock and opens a centered dialog", async ({ page }) => {
    await mockSignedIn(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/app/bills/");
    await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeHidden();
    const headerAdd = page.locator(".pulse-header-actions").getByRole("button", { name: "Add bill" });
    await expect(headerAdd).toBeVisible();
    await expect(headerAdd).toContainText("Add bill");
    await headerAdd.click();
    const dialog = page.getByRole("dialog", { name: "Add a bill" });
    await expect(dialog).toBeVisible();
    await settled(dialog);
    const box = (await dialog.boundingBox())!;
    expect(Math.round(box.width)).toBe(480);
    const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth);
    expect(Math.abs(box.x + box.width / 2 - viewportWidth / 2)).toBeLessThanOrEqual(1);
    await dialog.getByRole("button", { name: /^Add manually/ }).click();
    await expect(page.getByLabel("Bill name")).toBeFocused();
  });
});
