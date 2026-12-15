import { expect, test, type Page } from "@playwright/test";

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
  for (const route of ["/", "/login/"]) {
    await page.goto(route);
    await page.keyboard.press("Tab");
    const skipLink = page.getByRole("link", { name: "ข้ามไปเนื้อหา" });
    await expect(skipLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
  }

  await page.unrouteAll();
  await mockAuth(page, true);
  await page.goto("/app/");
  await expect(page.getByRole("button", { name: "Ploy" })).toBeVisible();
  await page.keyboard.press("Tab");
  const skipLink = page.getByRole("link", { name: "ข้ามไปเนื้อหา" });
  await expect(skipLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
});

test("keyboard users can open and cancel the manual form without losing their place", async ({
  page,
}) => {
  await mockAuth(page, true);
  await page.goto("/app/");
  const add = page.getByRole("button", { name: "เพิ่มบริการ" });
  await expect(add).toBeEnabled();
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("ชื่อบริการ")).toBeFocused();

  const cancel = page.getByRole("button", { name: "ยกเลิก" });
  await cancel.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("ชื่อบริการ")).toHaveCount(0);
  await expect(add).toBeFocused();
});

test("the landing CTA opens sign up from the landing page", async ({ page }) => {
  await mockAuth(page, false);
  await page.goto("/");
  const cta = page.getByRole("link", { name: "เริ่มใช้งานฟรี" });
  await cta.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/login\/\?mode=signup$/);
  await expect(page.getByRole("heading", { name: "สร้างบัญชีใหม่" })).toBeVisible();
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
  await page.getByRole("button", { name: "ลองเพิ่ม YouTube" }).click();
  await expect(page.getByText("฿667.00")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "เอา YouTube ออก" }),
  ).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.goto("/login/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.unrouteAll();
  await mockAuth(page, true);
  await page.goto("/app/");
  await page.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await page
    .getByLabel("ชื่อบริการ")
    .fill("VeryLongSubscriptionName".repeat(4));
  await page.getByLabel("ยอดต่อรอบ").fill("99999999");
  await page.getByLabel("วันเรียกเก็บครั้งถัดไป").fill("2099-12-31");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await expect(page.getByRole("button", { name: /^แก้ไข / })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const upcoming = page.locator(".upcoming li").first();
  expect(await upcoming.evaluate((row) => row.scrollWidth)).toBeLessThanOrEqual(
    await upcoming.evaluate((row) => row.clientWidth),
  );
});
