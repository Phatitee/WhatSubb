import { expect, test, type Page } from "@playwright/test";
import { isDockLayout, openManualAddBill } from "./add-bill";

async function mockAuth(page: Page, signedIn: boolean) {
  const bills: Record<string, unknown>[] = [];
  await page.route("**/api/v1/me", async (route) => {
    if (!signedIn) {
      await route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "11111111-1111-4111-8111-111111111111",
        email: "ploy@example.test",
        name: "Ploy",
        emailVerified: true,
        timezone: "Asia/Bangkok",
      }),
    });
  });
  await page.route("**/api/v1/subscriptions", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(bills),
      });
      return;
    }
    const input = route.request().postDataJSON();
    const created = {
      id: "22222222-2222-4222-8222-222222222222",
      ...input,
      trialEndDate: null,
      version: 1,
    };
    bills.push(created);
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      headers: { etag: '"1"' },
      body: JSON.stringify(created),
    });
  });
}

test("the skip link moves keyboard focus to the content on landing, login, and app", async ({
  page,
}) => {
  await mockAuth(page, false);
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();

  await page.goto("/login/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to sign in" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();

  await page.unrouteAll();
  await mockAuth(page, true);
  await page.goto("/app/");
  await expect(page.getByRole("button", { name: "Ploy" })).toBeVisible();
  await page.keyboard.press("Tab");
  const skipLink = page.getByRole("link", { name: "Skip to bills" });
  await expect(skipLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
});

test("keyboard users can open and cancel the manual form without losing their place", async ({
  page,
}) => {
  await mockAuth(page, true);
  await page.goto("/app/");
  const add = page.getByRole("button", { name: "Add bill" });
  await expect(add).toBeEnabled();
  await add.focus();
  await page.keyboard.press("Enter");
  // Both the header button and the dock's + open the same chooser, focused on its first row
  await expect(page.getByRole("button", { name: /^Pick a template/ })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /^Add manually/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Bill name")).toBeFocused();

  const cancel = page.getByRole("button", { name: "Cancel" });
  await cancel.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Bill name")).toHaveCount(0);
  await expect(add).toBeFocused();
});

test("the landing CTA opens sign up from the landing page", async ({ page }) => {
  await mockAuth(page, false);
  await page.goto("/");
  const cta = page.getByRole("link", { name: "Get started free" });
  await cta.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/login\/\?mode=signup$/);
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
});

test("the landing example, login, and app stay within a narrow dark viewport", async ({
  page,
}) => {
  await mockAuth(page, false);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });

  await page.goto("/");
  const brandHeight = await page
    .getByRole("link", { name: "WhatSubb" })
    .first()
    .evaluate((link) => link.getBoundingClientRect().height);
  expect(brandHeight).toBeGreaterThanOrEqual(44);
  await page.getByRole("button", { name: "Try adding YouTube" }).click();
  await expect(page.getByText("฿667.00")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Remove YouTube" }),
  ).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.goto("/login/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.unrouteAll();
  await mockAuth(page, true);
  await page.goto("/app/");
  await openManualAddBill(page);
  await page
    .getByLabel("Bill name")
    .fill("VeryLongSubscriptionName".repeat(4));
  await page.getByLabel("Amount per bill").fill("99999999");
  await page.getByLabel("Next billing date").fill("2099-12-31");
  await page.getByRole("button", { name: "Save bill" }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.goto("/app/bills/");
  await expect(page.getByRole("button", { name: /^Edit / })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  // At 320px Add bill is the dock's center + button, inside the viewport; the Account control stays in the header
  const dock = page.getByRole("navigation", { name: "Mobile navigation" });
  const addRect = await dock.getByRole("button", { name: "Add bill" }).boundingBox();
  const dockRect = await dock.boundingBox();
  const accountRect = await page.locator(".pulse-account-trigger").boundingBox();
  expect(addRect).not.toBeNull();
  expect(dockRect).not.toBeNull();
  expect(accountRect).not.toBeNull();
  expect(addRect!.x).toBeGreaterThanOrEqual(0);
  expect(addRect!.x + addRect!.width).toBeLessThanOrEqual(320);
  expect(Math.abs(addRect!.x + addRect!.width / 2 - (dockRect!.x + dockRect!.width / 2))).toBeLessThanOrEqual(2);
  expect(accountRect!.x + accountRect!.width).toBeLessThanOrEqual(320);

  // Scrolling to bottom clears the fixed mobile pill navigation bar
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const navRect = await page
    .getByRole("navigation", { name: "Mobile navigation" })
    .boundingBox();
  const billRow = page.locator(".billList article").last();
  const lastRowRect = await billRow.boundingBox();
  expect(navRect).not.toBeNull();
  expect(lastRowRect).not.toBeNull();
  expect(lastRowRect!.y + lastRowRect!.height).toBeLessThanOrEqual(navRect!.y);
  expect(await billRow.evaluate((row) => row.scrollWidth)).toBeLessThanOrEqual(
    await billRow.evaluate((row) => row.clientWidth),
  );

  // Bill cards keep their inner padding: logo and delete button never touch the card edges
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 640 });
    const cardRect = (await billRow.boundingBox())!;
    const logoRect = (await billRow.locator(".pulse-logo").first().boundingBox())!;
    const deleteRect = (await billRow.getByRole("button", { name: /^Delete / }).boundingBox())!;
    expect(logoRect.x - cardRect.x).toBeGreaterThanOrEqual(12);
    expect(cardRect.x + cardRect.width - (deleteRect.x + deleteRect.width)).toBeGreaterThanOrEqual(12);
  }
});

test("UX-39 preview dates follow the same local clock and stay in order", async ({ page }) => {
  await mockAuth(page, false);
  for (const [today, first, second] of [
    ["2026-12-17", "Tomorrow · 18 Dec", "Sun · 20 Dec"],
    ["2026-12-18", "Tomorrow · 19 Dec", "Mon · 21 Dec"],
  ]) {
    await page.clock.setFixedTime(new Date(today + "T10:00:00"));
    await page.goto("/");
    const rows = page.locator(".pulse-preview-row");
    await expect(rows.first()).toContainText(first);
    await expect(rows.first()).toContainText("Netflix");
    await expect(rows.first()).toContainText("฿349.00");
    await expect(rows.nth(1)).toContainText(second);
    await expect(rows.nth(1)).toContainText("Spotify");
    await expect(rows.nth(1)).toContainText("฿139.00");
  }
});

test("UX-40 phone demo keeps the result and action below the sticky header", async ({ page }) => {
  await mockAuth(page, false);
  for (const [width, height] of [[390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const jump = page.getByRole("link", { name: "Try demo" });
    await expect(jump).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("banner").getByRole("link", { name: "Sign in" })).toBeVisible();
    await jump.click();
    const amount = page.locator(".pulse-preview-summary .pulse-hero-amount");
    await expect(amount).toContainText("฿488.00");
    await page.getByRole("button", { name: "Try adding YouTube" }).click();
    await expect(amount).toContainText("฿667.00");
    const remove = page.getByRole("button", { name: "Remove YouTube" });
    for (const control of [amount, remove, page.getByText("+฿179.00", { exact: true })]) {
      await expect(control).toBeInViewport({ ratio: 1 });
      const header = (await page.getByRole("banner").boundingBox())!;
      expect((await control.boundingBox())!.y).toBeGreaterThanOrEqual(header.y + header.height);
    }
    await remove.click();
    await expect(amount).toContainText("฿488.00");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test("UX-04 UX-31 UX-40 keep navigation and entry actions inside 320px with doubled text", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const signedIn of [false, true]) {
    await page.unrouteAll();
    await mockAuth(page, signedIn);
    if (signedIn) {
      await page.route("**/api/v1/documents", route => route.fulfill({ json: [] }));
    }
    await page.goto(signedIn ? "/app/bills/" : "/");
    await expect(page.getByText(signedIn ? "0 to review" : "Try demo", { exact: true })).toBeVisible();
    const actions = page.locator(signedIn
      ? ".pulse-mobile-tab, .pulse-page-head .pulse-section-link, .pulse-page-head .pulse-badge"
      : ".pulse-landing-nav-actions a, .pulse-landing-actions a, .pulse-preview-action");
    const outside = await actions.evaluateAll(async elements => {
      await document.fonts.ready;
      const sizes = elements.map(el => parseFloat(getComputedStyle(el).fontSize));
      elements.forEach((el, i) => { (el as HTMLElement).style.fontSize = sizes[i] * 2 + "px"; });
      return elements.filter(el => {
        const rect = el.getBoundingClientRect();
        return rect.left < 0 || rect.right > window.innerWidth;
      }).map(el => el.textContent);
    });
    expect.soft(outside).toEqual([]);
  }
});
