import { expect, test, type Page } from "@playwright/test";
import { bill, longSchedule, mockApp, PNG_BYTES } from "./app-fixtures";
import { settled } from "./add-bill";

// These checks set their own viewport, so one browser project is enough.
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Runs once at explicit widths");
});

const chooser = (page: Page) => page.getByRole("dialog", { name: "Add a bill" });

async function addTrigger(page: Page, width: number) {
  return width < 960
    ? page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" })
    : page.locator(".pulse-header-actions").getByRole("button", { name: "Add bill" });
}

test.describe("Add a bill overlay", () => {
  for (const width of [390, 959, 960, 1440]) {
    test(`at ${width}px the right trigger opens the chooser without moving the page`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      const state = await mockApp(page, { bills: longSchedule() });
      await page.goto("/app/bills/");
      await expect(page.locator(".billList article")).toHaveCount(14);
      await page.getByLabel("Search bills").fill("Service");
      await page.evaluate(() => window.scrollTo(0, 400));
      await page.waitForTimeout(100);

      const trigger = await addTrigger(page, width);
      await expect(trigger).toBeVisible();
      if (width < 960) await expect(page.locator(".pulse-header-actions .pulse-add-cta")).toBeHidden();
      else await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeHidden();

      const marker = page.locator(".billList article").nth(6);
      const before = (await marker.boundingBox())!;
      const scrollBefore = await page.evaluate(() => window.scrollY);
      const widthBefore = await page.evaluate(() => document.documentElement.clientWidth);

      // Focus and click the way a person's click on a visible button does. Playwright's own
      // click first scrolls the sticky header button past the page's scroll padding.
      await trigger.evaluate((el: HTMLElement) => el.focus({ preventScroll: true }));
      await trigger.dispatchEvent("click");
      const dialog = chooser(page);
      await expect(dialog).toBeVisible();
      await settled(dialog);
      const box = (await dialog.boundingBox())!;
      // Classic scrollbars keep their gutter, so measure against the area left of it
      const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth);
      if (width < 960) {
        // A compact menu floating just above the dock's +, centered on it
        const plus = (await trigger.boundingBox())!;
        expect(Math.round(box.width)).toBe(Math.min(300, viewportWidth - 20));
        expect(Math.abs(box.x + box.width / 2 - (plus.x + plus.width / 2))).toBeLessThanOrEqual(1);
        expect(Math.abs(box.y + box.height - (plus.y - 16))).toBeLessThanOrEqual(1);
      } else {
        // Centered dialog about 480px wide
        expect(Math.round(box.width)).toBe(480);
        expect(Math.abs(box.x + box.width / 2 - viewportWidth / 2)).toBeLessThanOrEqual(1);
      }

      // Nothing behind it moved, scrolled or changed width
      const after = (await marker.boundingBox())!;
      expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
      expect(await page.evaluate(() => document.documentElement.clientWidth)).toBe(widthBefore);
      await page.mouse.wheel(0, 600);
      await page.waitForTimeout(150);
      expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);

      // Four full-width rows
      const rows = dialog.locator(".pulse-flow-choice");
      await expect(rows).toHaveCount(4);
      for (let i = 0; i < 4; i++) {
        const row = (await rows.nth(i).boundingBox())!;
        expect(row.width).toBeGreaterThan(box.width - 48);
      }

      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect(page.getByLabel("Search bills")).toHaveValue("Service");
      expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
      // Opening the chooser created nothing and asked for nothing
      expect(state.writes).toEqual([]);
    });
  }

  test("Back keeps a manual draft; closing a changed draft asks first; reduced motion has no animation", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await mockApp(page);
    await page.goto("/app/");
    const add = page.getByRole("button", { name: "Add bill" });
    await add.click();
    const dialog = chooser(page);
    expect(await dialog.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    await dialog.getByRole("button", { name: /^Add manually/ }).click();
    const manual = page.getByRole("dialog", { name: "Add manually" });
    await expect(page.getByLabel("Bill name")).toBeFocused();
    await page.getByLabel("Bill name").fill("Gym");
    await manual.getByRole("button", { name: "Back" }).click();
    await expect(chooser(page)).toBeVisible();
    await chooser(page).getByRole("button", { name: /^Add manually/ }).click();
    await expect(page.getByLabel("Bill name")).toHaveValue("Gym");

    // Escape on a changed draft asks; keeping the draft leaves everything as it was
    page.once("dialog", (confirm) => {
      expect(confirm.message()).toContain("Discard this bill?");
      void confirm.dismiss();
    });
    await page.keyboard.press("Escape");
    await expect(page.getByLabel("Bill name")).toHaveValue("Gym");
    page.once("dialog", (confirm) => void confirm.accept());
    await manual.getByRole("button", { name: "Close" }).click();
    await expect(manual).toHaveCount(0);
    await expect(add).toBeFocused();

    // A fresh form after discarding
    await add.click();
    await chooser(page).getByRole("button", { name: /^Add manually/ }).click();
    await expect(page.getByLabel("Bill name")).toHaveValue("");
  });

  test("Edit skips the chooser and keeps edit behavior; the ?add=1 link still opens the form", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await mockApp(page, { bills: [bill(1, "Netflix", 34900, "2027-01-17")] });
    await page.goto("/app/bills/");
    await page.getByRole("button", { name: "Edit Netflix" }).click();
    const edit = page.getByRole("dialog", { name: "Edit bill" });
    await expect(edit).toBeVisible();
    await expect(edit.getByRole("button", { name: "Back" })).toHaveCount(0);
    await expect(edit.getByLabel("Bill name")).toHaveValue("Netflix");
    await edit.getByRole("button", { name: "Cancel" }).click();
    await expect(edit).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Edit Netflix" })).toBeFocused();

    await page.goto("/app/bills/?add=1&from=email");
    await expect(page.getByRole("dialog", { name: "Add manually" })).toBeVisible();
    await expect(page).toHaveURL(/\/app\/bills\/\?from=email$/);
  });

  test("on Account, Add manually saves in place and the other pages see the new bill", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const state = await mockApp(page);
    await page.goto("/app/account/");
    await expect(page.getByRole("heading", { name: "Account & reminders" })).toBeVisible();
    await page.getByRole("button", { name: "Add bill" }).click();
    await chooser(page).getByRole("button", { name: /^Add manually/ }).click();
    await page.getByLabel("Bill name").fill("Cloud backup");
    await page.getByLabel("Amount per bill").fill("99");
    await page.getByRole("button", { name: "Save bill" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "Cloud backup added." })).toBeVisible();
    await expect(page).toHaveURL(/\/app\/account\/$/);
    expect(state.writes).toEqual(["POST /api/v1/subscriptions"]);
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Bills", exact: true }).click();
    await expect(page.locator(".billList article").filter({ hasText: "Cloud backup" })).toBeVisible();
  });

  test("Calendar and empty states open the same overlay without leaving the page", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApp(page);
    await page.goto("/app/calendar/");
    await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" }).click();
    await expect(chooser(page)).toBeVisible();
    await expect(page).toHaveURL(/\/app\/calendar\/$/);
    await page.keyboard.press("Escape");

    await page.goto("/app/");
    await page.getByRole("button", { name: "Add your first bill" }).click();
    await expect(page.getByRole("dialog", { name: "Add manually" })).toBeVisible();
    await expect(page.getByLabel("Bill name")).toBeFocused();
  });
});

test.describe("Scan receipt step", () => {
  test("missing consent is asked in place, then a scan goes straight to review with one pending result", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const state = await mockApp(page, { consent: false, readingPolls: 1 });
    await page.goto("/app/");
    await page.getByRole("button", { name: "Add bill" }).click();
    await chooser(page).getByRole("button", { name: /^Scan receipt/ }).click();
    const scan = page.getByRole("dialog", { name: "Scan receipt" });
    await expect(scan.getByText("Allow AI to read your receipts?")).toBeVisible();
    // Nothing was written before the user agreed
    expect(state.writes).toEqual([]);
    await scan.getByRole("button", { name: "Allow AI reading" }).click();
    await expect(scan.getByRole("button", { name: "Upload a file" })).toBeVisible();
    await scan.getByLabel("Upload receipt for OCR").setInputFiles({ name: "melody.png", mimeType: "image/png", buffer: PNG_BYTES });

    const review = page.getByRole("dialog", { name: "Review receipt" });
    await expect(review).toBeVisible();
    await expect(review.getByText("MelodyPlus").first()).toBeVisible();
    await settled(review);
    // The receipt comparison has more room than the chooser
    expect(Math.round((await review.boundingBox())!.width)).toBe(760);
    expect(state.writes).toEqual(["POST /api/v1/receipt-ocr/consent", "POST /api/v1/documents"]);

    // Closing keeps the result waiting in Pending Review, counted once
    await review.getByRole("button", { name: "Close" }).click();
    await expect(review).toHaveCount(0);
    await expect(page.getByTestId("pending-badge")).toHaveText("1");
    await expect(page.getByRole("region", { name: /needs your review/ })).toContainText("1 subscription needs your review");
  });

  test("a failed scan offers Retry and manual entry, and declining consent leads to manual entry", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApp(page, { scanOutcome: "failed", readingPolls: 0 });
    await page.goto("/app/");
    await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" }).click();
    await page.getByRole("button", { name: /^Scan receipt/ }).click();
    const scan = page.getByRole("dialog", { name: "Scan receipt" });
    await scan.getByLabel("Upload receipt for OCR").setInputFiles({ name: "blurry.png", mimeType: "image/png", buffer: PNG_BYTES });
    const alert = scan.getByRole("alert");
    await expect(alert).toContainText("Could not read bill details.");
    await expect(alert.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(scan.getByRole("button", { name: "Retry blurry.png" })).toBeVisible();
    await alert.getByRole("button", { name: "Enter manually" }).click();
    await expect(page.getByRole("dialog", { name: "Add manually" })).toBeVisible();
    await expect(page.getByLabel("Bill name")).toBeFocused();
  });
});

test.describe("Find in Gmail step", () => {
  test("shows the range and searches only when asked; results open Pending Review", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const state = await mockApp(page, { gmail: { available: true, connected: true } });
    await page.goto("/app/");
    await page.getByRole("button", { name: "Add bill" }).click();
    await chooser(page).getByRole("button", { name: /^Find in Gmail/ }).click();
    const gmail = page.getByRole("dialog", { name: "Find in Gmail" });
    await expect(gmail.getByText("ploy.bills@example.test")).toBeVisible();
    await expect(gmail.getByLabel("Search range")).toHaveValue("90");
    expect(state.writes).toEqual([]);
    await gmail.getByLabel("Search range").selectOption("365");
    await gmail.getByRole("button", { name: "Search Gmail" }).click();
    await expect(gmail.getByText(/2 new to review/)).toBeVisible();
    expect(state.syncs).toEqual([{ rangeDays: 365 }]);
    await gmail.getByRole("button", { name: "Open Pending Review" }).click();
    await expect(gmail).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Notification Center" })).toBeVisible();
  });

  test("offers to connect without connecting until asked", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const state = await mockApp(page, { gmail: { available: true, connected: false } });
    await page.goto("/app/");
    await page.getByRole("button", { name: "Add bill" }).click();
    await chooser(page).getByRole("button", { name: /^Find in Gmail/ }).click();
    const gmail = page.getByRole("dialog", { name: "Find in Gmail" });
    await expect(gmail.getByRole("button", { name: "Connect Gmail" })).toBeVisible();
    await expect(gmail.getByLabel("Search range")).toBeVisible();
    expect(state.connects).toBe(0);
    expect(state.writes).toEqual([]);
  });
});

for (const path of ["/app/", "/app/account/"]) {
  test(`empty receipt history opens forwarding from ${path} without writes`, async ({ page }) => {
    const state = await mockApp(page);
    await page.goto(path + "?action=scan");
    const dialog = page.getByRole("dialog", { name: "Scan receipt" });
    await expect(dialog).toContainText("No receipts yet");
    await dialog.getByRole("link", { name: "Find my forwarding address" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/app\/account\/#receipt-forwarding$/);
    await expect(page.getByRole("region", { name: /Receipt email forwarding/ })).toBeInViewport();
    expect(state.writes).toEqual([]);
  });
}
