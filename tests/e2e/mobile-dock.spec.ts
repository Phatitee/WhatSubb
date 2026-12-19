import { expect, test, type Page } from "@playwright/test";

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

  test("+ opens the add menu, which Escape, an outside tap and a tab switch close", async ({ page }) => {
    await mockSignedIn(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/app/bills/");
    const dock = page.getByRole("navigation", { name: "Mobile navigation" });
    const add = dock.getByRole("button", { name: "Add bill" });
    const menu = page.getByRole("menu", { name: "Add a bill" });

    await add.click();
    await expect(add).toHaveAttribute("aria-expanded", "true");
    await expect(menu.getByRole("menuitem")).toHaveText([
      /Enter bill details.*Type the name, amount and due date/,
      /Scan a receipt.*Upload a receipt and check what AI reads/,
    ]);
    // The menu opens above the + and stays inside the screen
    const menuBox = (await menu.boundingBox())!;
    const addBox = (await add.boundingBox())!;
    expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(addBox.y);
    expect(menuBox.x).toBeGreaterThanOrEqual(0);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(390);

    // Keyboard: focus starts on the first option, arrows move, Escape closes and returns focus
    await expect(menu.getByRole("menuitem", { name: /Enter bill details/ })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem", { name: /Scan a receipt/ })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(add).toBeFocused();
    await expect(add).toHaveAttribute("aria-expanded", "false");

    // Tapping outside closes it
    await add.click();
    await expect(menu).toBeVisible();
    await page.getByRole("heading", { level: 1 }).click();
    await expect(menu).toHaveCount(0);

    // Tapping another tab closes it and switches page
    await add.click();
    await expect(menu).toBeVisible();
    await dock.getByRole("link", { name: "Calendar" }).click();
    await expect(page).toHaveURL(/\/app\/calendar\/$/);
    await expect(menu).toHaveCount(0);
  });

  test("Enter bill details opens the bill form and Cancel returns focus to +", async ({ page }) => {
    await mockSignedIn(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/app/bills/");
    const add = page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" });
    await add.click();
    await page.getByRole("menuitem", { name: /Enter bill details/ }).click();
    await expect(page.getByRole("menu", { name: "Add a bill" })).toHaveCount(0);
    await expect(page.getByLabel("Bill name")).toBeFocused();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByLabel("Bill name")).toHaveCount(0);
    await expect(add).toBeFocused();
  });

  test("desktop keeps the header Add bill button and hides the dock", async ({ page }) => {
    await mockSignedIn(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/app/bills/");
    await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeHidden();
    const headerAdd = page.locator(".pulse-header-actions").getByRole("button", { name: "Add bill" });
    await expect(headerAdd).toBeVisible();
    await expect(headerAdd).toContainText("Add bill");
    await headerAdd.click();
    await expect(page.getByRole("menu", { name: "Add a bill" })).toHaveCount(0);
    await expect(page.getByLabel("Bill name")).toBeFocused();
  });
});
