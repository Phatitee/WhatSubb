import { expect, test, type Page } from "@playwright/test";
import { mockApp } from "./app-fixtures";

const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const DAY = 24 * 60 * 60 * 1000;
const PREFS_KEY = "whatsubb.installGuide.v1";

// These tests set their own device, so they run once, in the phone project.
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Phone-only guide");
});

const guide = (page: Page) => page.getByRole("dialog", { name: "Home Screen guide" });

async function readPrefs(page: Page) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), PREFS_KEY);
}

test.describe("Home Screen guide on iPhone Safari", () => {
  test.use({
    storageState: { cookies: [], origins: [] },
    userAgent: IPHONE_SAFARI,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("opens once after the app is ready and walks through five steps with stable controls", async ({ page }) => {
    await mockApp(page);
    await page.goto("/app/");
    const start = Date.now();
    const dialog = guide(page);
    await expect(dialog).toBeVisible({ timeout: 6000 });
    expect(Date.now() - start).toBeGreaterThanOrEqual(1400);
    await expect(dialog.getByRole("heading", { name: "Keep WhatSubb on your Home Screen" })).toBeVisible();

    // Full-viewport takeover with a centered panel about 92% wide
    const panel = dialog.locator(".pulse-install-panel");
    const panelBox = (await panel.boundingBox())!;
    expect(Math.round(panelBox.width)).toBe(Math.round(390 * 0.92));
    await expect(dialog.getByText("Step 1 of 5")).toBeVisible();
    await expect(dialog.getByRole("img", { name: /WhatSubb icon/ }).locator("img[src='/apple-touch-icon.png']")).toHaveCount(1);
    await expect(dialog.getByRole("button", { name: "Maybe later" })).toBeVisible();

    const close = dialog.getByRole("button", { name: "Close" });
    const optOut = dialog.getByRole("checkbox", { name: "Don’t show this again" });
    const closeBox = (await close.boundingBox())!;
    const optOutBox = (await optOut.boundingBox())!;

    await dialog.getByRole("button", { name: "Show me how" }).click();
    await expect(page.getByRole("heading", { name: "Open Safari’s menu" })).toBeVisible();
    await expect(dialog.getByText("Step 2 of 5")).toBeVisible();
    await expect(dialog.getByText(/Page Menu button/)).toBeVisible();
    // The picture shows the same target the text names
    await expect(dialog.getByRole("img", { name: /Page Menu button/ }).locator('[data-art-target="page-menu"]')).toHaveCount(1);
    for (const [box, locator] of [[closeBox, close], [optOutBox, optOut]] as const) {
      const now = (await locator.boundingBox())!;
      expect(Math.abs(now.y - box.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(now.x - box.x)).toBeLessThanOrEqual(1);
    }

    // Keyboard and swipe
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("heading", { name: "Tap Share" })).toBeVisible();
    await expect(dialog.locator('[data-art-target="share"]')).toHaveCount(1);
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("heading", { name: "Open Safari’s menu" })).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("heading", { name: "Tap Share" })).toBeVisible();
    const art = (await dialog.locator(".pulse-install-art").boundingBox())!;
    await page.mouse.move(art.x + art.width - 20, art.y + art.height / 2);
    await page.mouse.down();
    await page.mouse.move(art.x + 20, art.y + art.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByRole("heading", { name: "Scroll to Add to Home Screen" })).toBeVisible();
    await expect(dialog.getByText(/tap Edit Actions/)).toBeVisible();
    await expect(dialog.locator('[data-art-target="add-to-home"]')).toHaveCount(1);

    await dialog.getByRole("button", { name: "Next" }).click();
    await expect(page.getByRole("heading", { name: "Turn on Open as Web App, then tap Add" })).toBeVisible();
    await expect(dialog.getByText(/If you see Open as Web App, turn it on/)).toBeVisible();
    await expect(dialog.locator('[data-art-target="web-app"]')).toHaveCount(1);
    await expect(dialog.locator('[data-art-target="add"]')).toHaveCount(1);
    await expect(dialog.getByText("Step 5 of 5")).toBeVisible();
    await dialog.getByRole("button", { name: "Got it" }).click();
    await expect(dialog).toHaveCount(0);

    // Got it waits 30 days and does not claim an installation
    const prefs = await readPrefs(page);
    expect(prefs.installed).toBe(false);
    expect(prefs.optedOut).toBe(false);
    expect(Math.abs(prefs.snoozedUntil - (Date.now() + 30 * DAY))).toBeLessThan(60_000);

    // Navigation and reload in the same session never reopen it
    await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "Bills" }).click();
    await page.reload();
    await page.waitForTimeout(2500);
    await expect(guide(page)).toHaveCount(0);
  });

  test("X waits exactly 7 days before the guide may open again", async ({ page, context }) => {
    await mockApp(page);
    await page.goto("/app/");
    const dialog = guide(page);
    await expect(dialog).toBeVisible({ timeout: 6000 });
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
    const { snoozedUntil } = await readPrefs(page);

    // A new tab is a new browser session
    const before = await context.newPage();
    await before.clock.setFixedTime(new Date(snoozedUntil - 60_000));
    await mockApp(before);
    await before.goto("/app/");
    await before.waitForTimeout(2500);
    await expect(guide(before)).toHaveCount(0);

    const after = await context.newPage();
    await after.clock.setFixedTime(new Date(snoozedUntil + 1000));
    await mockApp(after);
    await after.goto("/app/");
    await expect(guide(after)).toBeVisible({ timeout: 6000 });
  });

  test("ticking Don’t show this again on a middle step stops it until tips are turned back on in Account", async ({ page, context }) => {
    await mockApp(page);
    await page.goto("/app/");
    const dialog = guide(page);
    await expect(dialog).toBeVisible({ timeout: 6000 });
    await dialog.getByRole("button", { name: "Show me how" }).click();
    await dialog.getByRole("checkbox", { name: "Don’t show this again" }).check();
    await dialog.getByRole("button", { name: "Back" }).click();
    await expect(dialog.getByRole("checkbox", { name: "Don’t show this again" })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(guide(page)).toHaveCount(0);
    expect((await readPrefs(page)).optedOut).toBe(true);

    const later = await context.newPage();
    await later.clock.setFixedTime(new Date(Date.now() + 60 * DAY));
    await mockApp(later);
    await later.goto("/app/");
    await later.waitForTimeout(2500);
    await expect(guide(later)).toHaveCount(0);

    // Account reopens it regardless, and can turn automatic tips back on
    await later.goto("/app/account/");
    const card = later.locator("#install-whatsubb");
    const toggle = card.getByRole("checkbox", { name: "Show install tips automatically" });
    await expect(toggle).not.toBeChecked();
    await card.getByRole("button", { name: "Show me how" }).click();
    const reopened = guide(later);
    await expect(reopened).toBeVisible();
    await expect(reopened.getByRole("checkbox", { name: "Don’t show this again" })).toBeChecked();
    await reopened.getByRole("button", { name: "Close" }).click();
    await expect(card.getByRole("button", { name: "Show me how" })).toBeFocused();
    await toggle.check();
    expect((await readPrefs(later)).optedOut).toBe(false);
  });

  test("waits while another flow is open, then opens when the app is idle", async ({ page }) => {
    await mockApp(page);
    await page.goto("/app/");
    const add = page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Add bill" });
    await add.click();
    await expect(page.getByRole("dialog", { name: "Add a bill" })).toBeVisible();
    await page.waitForTimeout(3500);
    await expect(guide(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(guide(page)).toBeVisible({ timeout: 6000 });
  });

  test("works without browser storage", async ({ page }) => {
    await page.addInitScript(() => {
      for (const name of ["localStorage", "sessionStorage"]) {
        Object.defineProperty(window, name, {
          configurable: true,
          get() {
            throw new DOMException("Storage is disabled", "SecurityError");
          },
        });
      }
    });
    await mockApp(page);
    await page.goto("/app/");
    const dialog = guide(page);
    await expect(dialog).toBeVisible({ timeout: 6000 });
    await dialog.getByRole("button", { name: "Maybe later" }).click();
    await expect(dialog).toHaveCount(0);
    await page.waitForTimeout(2500);
    await expect(dialog).toHaveCount(0);
  });

  test("fits a short screen with every control reachable", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 480 });
    await mockApp(page);
    await page.goto("/app/");
    const dialog = guide(page);
    await expect(dialog).toBeVisible({ timeout: 6000 });
    for (const name of ["Close", "Maybe later", "Show me how"]) {
      await expect(dialog.getByRole("button", { name })).toBeInViewport();
    }
    await expect(dialog.getByRole("checkbox", { name: "Don’t show this again" })).toBeInViewport();
  });

  test("stays away from sign-in and public pages", async ({ page }) => {
    await mockApp(page, { signedIn: false });
    await page.goto("/login/");
    await page.waitForTimeout(2500);
    await expect(guide(page)).toHaveCount(0);
    await page.goto("/");
    await page.waitForTimeout(2500);
    await expect(guide(page)).toHaveCount(0);
  });
});

test.describe("Home Screen guide in a standalone launch", () => {
  test.use({
    storageState: { cookies: [], origins: [] },
    userAgent: IPHONE_SAFARI,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("never opens by itself and Account shows the installation status", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window.navigator, "standalone", { configurable: true, get: () => true });
    });
    await mockApp(page);
    await page.goto("/app/");
    await page.waitForTimeout(3000);
    await expect(guide(page)).toHaveCount(0);
    await page.goto("/app/account/");
    await page.locator("#install-whatsubb").getByRole("button", { name: "Installation status" }).click();
    await expect(page.getByRole("heading", { name: "You’re using WhatSubb from your Home Screen" })).toBeVisible();
  });
});

test.describe("Install prompt on Android Chrome", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  async function withFakePrompt(page: Page, outcome: "accepted" | "dismissed") {
    await page.addInitScript((choice) => {
      const win = window as unknown as { __promptCalls: number };
      win.__promptCalls = 0;
      document.addEventListener("DOMContentLoaded", () => {
        const event = new Event("beforeinstallprompt", { cancelable: true }) as Event & Record<string, unknown>;
        event.prompt = () => {
          win.__promptCalls += 1;
          return Promise.resolve();
        };
        event.userChoice = Promise.resolve({ outcome: choice, platform: "web" });
        window.dispatchEvent(event);
      });
    }, outcome);
  }

  test("offers Install WhatSubb, shows the browser prompt only on a tap, and stops after acceptance", async ({ page }) => {
    await withFakePrompt(page, "accepted");
    await mockApp(page);
    await page.goto("/app/");
    const dialog = guide(page);
    await expect(dialog).toBeVisible({ timeout: 6000 });
    expect(await page.evaluate(() => (window as unknown as { __promptCalls: number }).__promptCalls)).toBe(0);
    await dialog.getByRole("button", { name: "Install WhatSubb" }).click();
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __promptCalls: number }).__promptCalls)).toBe(1);
    expect((await readPrefs(page)).installed).toBe(true);
    // The event is used once: Account (reached in the app, as the browser keeps no new prompt)
    // offers no second native prompt and reports what the browser said
    await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "Account" }).click();
    const card = page.locator("#install-whatsubb");
    await expect(card).toContainText("This browser reported that WhatSubb was installed.");
    await expect(card.getByRole("button", { name: "Install now" })).toHaveCount(0);
  });

  test("a dismissed browser prompt waits 7 days, and manual steps explain bookmark shortcuts", async ({ page }) => {
    await withFakePrompt(page, "dismissed");
    await mockApp(page);
    await page.goto("/app/");
    const dialog = guide(page);
    await expect(dialog).toBeVisible({ timeout: 6000 });
    await dialog.getByRole("button", { name: "Install WhatSubb" }).click();
    await expect(dialog).toHaveCount(0);
    const prefs = await readPrefs(page);
    expect(Math.abs(prefs.snoozedUntil - (Date.now() + 7 * DAY))).toBeLessThan(60_000);

    await page.goto("/app/account/");
    await page.locator("#install-whatsubb").getByRole("button", { name: "Show me how" }).click();
    const manual = guide(page);
    await manual.getByRole("button", { name: "Show me how" }).click();
    await expect(manual.getByRole("heading", { name: "Open Chrome’s menu" })).toBeVisible();
    await expect(manual.locator('[data-art-target="menu"]')).toHaveCount(1);
    await manual.getByRole("button", { name: "Next" }).click();
    await expect(manual.getByRole("heading", { name: "Tap Install and create shortcut" })).toBeVisible();
    await expect(manual.getByText("Older versions of Chrome say Install app, or Add to Home screen, instead.")).toBeVisible();
    await expect(manual.locator('[data-art-target="install-and-shortcut"]')).toHaveText(/Install and create shortcut/);
    await manual.getByRole("button", { name: "Next" }).click();
    await expect(manual.getByRole("heading", { name: "Choose Install" })).toBeVisible();
    await expect(manual.getByText(/Create shortcut only adds a link/)).toBeVisible();
    await expect(manual.locator('[data-art-target="install"]')).toHaveText(/Install/);
    await expect(manual.getByText("Step 4 of 4")).toBeVisible();
  });

  test("an installation event updates an open guide immediately", async ({ page }) => {
    await mockApp(page);
    await page.goto("/app/");
    const dialog = guide(page);
    await expect(dialog).toBeVisible({ timeout: 6000 });
    await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
    await expect(page.getByRole("heading", { name: "WhatSubb is installed" })).toBeVisible();
  });
});

test.describe("Desktop", () => {
  test.use({ storageState: { cookies: [], origins: [] }, isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 },
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" });

  test("never takes over by itself; Account offers the guide", async ({ page }) => {
    await mockApp(page);
    await page.goto("/app/");
    await page.waitForTimeout(3000);
    await expect(guide(page)).toHaveCount(0);
    await page.goto("/app/account/");
    await page.locator("#install-whatsubb").getByRole("button", { name: "Show me how" }).click();
    await expect(guide(page).getByRole("heading", { name: "Install WhatSubb on this computer" })).toBeVisible();
  });
});
