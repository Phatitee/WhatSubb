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

const TABS = ["Schedule", "Bills", "Feed", "Account"];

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

    // The + sits between Bills and Feed, centered in the dock, and the header Add bill is gone
    const dockBox = (await dock.boundingBox())!;
    const addBox = (await add.boundingBox())!;
    const billsBox = (await dock.getByRole("link", { name: "Bills" }).boundingBox())!;
    const feedBox = (await dock.getByRole("link", { name: "Feed" }).boundingBox())!;
    expect(Math.abs(addBox.x + addBox.width / 2 - (dockBox.x + dockBox.width / 2))).toBeLessThanOrEqual(2);
    expect(billsBox.x + billsBox.width).toBeLessThanOrEqual(addBox.x);
    expect(addBox.x + addBox.width).toBeLessThanOrEqual(feedBox.x);
    expect(addBox.width).toBeGreaterThanOrEqual(44);
    await expect(page.locator(".pulse-header-actions .pulse-add-cta")).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

    // Icon tabs still navigate
    await dock.getByRole("link", { name: "Feed" }).click();
    await expect(page).toHaveURL(/\/app\/feed\/$/);
    await expect(dock.getByRole("link", { name: "Feed" })).toHaveAttribute("aria-current", "page");
  });

  test("+ opens a compact menu just above it, which Escape, the + and an outside tap dismiss", async ({ page }) => {
    await mockSignedIn(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/app/bills/");
    const dock = page.getByRole("navigation", { name: "Mobile navigation" });
    const add = dock.getByRole("button", { name: "Add bill" });
    const menu = page.getByRole("dialog", { name: "Add a bill" });
    const dockBefore = (await dock.boundingBox())!;
    const plus = (await add.boundingBox())!;
    const scrollBefore = await page.evaluate(() => window.scrollY);

    await expect(add).toHaveAttribute("aria-haspopup", "dialog");
    await add.click();
    await expect(menu).toBeVisible();

    // The original 160 ms entrance on the card: fade in, scale up from 0.97, rise 6 px.
    const motion = await menu.evaluate((dialog) => {
      const card = dialog.querySelector(".pulse-flow-sheet")!;
      const style = getComputedStyle(card);
      return {
        dialogAnimation: getComputedStyle(dialog).animationName,
        name: style.animationName,
        duration: style.animationDuration,
        // Grows from the bottom edge, toward the +
        originAtBottom: Math.abs(parseFloat(style.transformOrigin.split(" ")[1]) - (card as HTMLElement).offsetHeight) <= 1,
      };
    });
    expect(motion).toEqual({ dialogAnimation: "none", name: "pulse-dock-chooser-in", duration: "0.16s", originAtBottom: true });
    const keyframes = await menu.evaluate((dialog) => {
      const [animation] = dialog.querySelector(".pulse-flow-sheet")!.getAnimations();
      return (animation.effect as KeyframeEffect).getKeyframes().map((k) => ({ opacity: k.opacity, transform: k.transform }));
    });
    expect(keyframes[0]).toEqual({ opacity: "0", transform: "translateY(6px) scale(0.97)" });
    expect(keyframes[keyframes.length - 1]).toEqual({ opacity: "1", transform: "none" });
    await settled(menu);

    // Every option, in order, with nothing added or removed
    await expect(menu.locator(".pulse-flow-choice")).toHaveText([
      /Pick a template.*Netflix, electricity, rent and more\./,
      /Add manually.*Enter your bill details\./,
      /Scan receipt.*Take a photo or upload a receipt\./,
      /Find in Gmail.*Find recurring bills in your inbox\./,
    ]);
    await expect(menu.getByRole("button", { name: "Back" })).toHaveCount(0);

    // Compact, horizontally centered on the +, ending just above it; the dock and page hold still
    const box = (await menu.boundingBox())!;
    expect(Math.round(box.width)).toBe(300);
    expect(Math.abs(box.x + box.width / 2 - (plus.x + plus.width / 2))).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y + box.height - (plus.y - 16))).toBeLessThanOrEqual(1);
    expect(box.height).toBeLessThan(844 * 0.5);
    expect(await dock.boundingBox()).toEqual(dockBefore);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
    // The menu's close control sits exactly over the + in its open state
    const close = menu.getByRole("button", { name: "Close" });
    const closeBox = (await close.boundingBox())!;
    expect(Math.abs(closeBox.x - plus.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(closeBox.y - plus.y)).toBeLessThanOrEqual(1);

    // Keyboard: focus starts on the first row, Escape closes and returns focus to +
    await expect(menu.getByRole("button", { name: /^Pick a template/ })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(add).toBeFocused();

    // Tapping the + again closes it
    await add.click();
    await expect(menu).toBeVisible();
    await page.mouse.click(plus.x + plus.width / 2, plus.y + plus.height / 2);
    await expect(menu).toHaveCount(0);
    await expect(add).toBeFocused();

    // A tap outside closes it too
    await add.click();
    await expect(menu).toBeVisible();
    await page.mouse.click(20, 120);
    await expect(menu).toHaveCount(0);

    // Tabs stay where they were and still navigate after the menu closes
    await dock.getByRole("link", { name: "Feed" }).click();
    await expect(page).toHaveURL(/\/app\/feed\/$/);
    await expect(menu).toHaveCount(0);
  });

  test("each menu option opens its own flow once and the menu closes", async ({ page }) => {
    await mockSignedIn(page);
    await page.route("**/api/v1/email-accounts", (route) => route.fulfill({ json: { gmailAvailable: true, accounts: [] } }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/app/bills/");
    const add = page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" });
    const flows: [RegExp, string][] = [
      [/^Pick a template/, "Pick a template"],
      [/^Add manually/, "Add manually"],
      [/^Scan receipt/, "Scan receipt"],
      [/^Find in Gmail/, "Find in Gmail"],
    ];
    for (const [option, title] of flows) {
      await add.click();
      await page.getByRole("button", { name: option }).click();
      await expect(page.getByRole("dialog")).toHaveCount(1);
      const step = page.getByRole("dialog", { name: title });
      await expect(step).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Add a bill" })).toHaveCount(0);
      // The chosen step fills the screen; the floating menu is gone
      await settled(step);
      expect(await step.getAttribute("data-anchor")).toBeNull();
      expect(Math.round((await step.boundingBox())!.height)).toBe(844);
      // Focus moved into the new step
      expect(await step.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      if (title === "Add manually") await expect(page.getByLabel("Bill name")).toBeFocused();
      await step.getByRole("button", { name: "Close" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(add).toBeFocused();
    }
  });

  test("reduced motion shows the menu without animation", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockSignedIn(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/app/bills/");
    const add = page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" });
    await add.click();
    const menu = page.getByRole("dialog", { name: "Add a bill" });
    await expect(menu).toBeVisible();
    expect(await menu.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    // At 320 px the menu keeps 10 px from each edge
    const box = (await menu.boundingBox())!;
    expect(Math.round(box.x)).toBe(10);
    expect(Math.round(box.width)).toBe(300);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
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
