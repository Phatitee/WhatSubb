import { expect, test } from "@playwright/test";

test("the skip link moves keyboard focus to the content on both pages", async ({ page }) => {
  for (const route of ["/", "/tracker/"]) {
    await page.goto(route);
    await page.keyboard.press("Tab");
    const skipLink = page.getByRole("link", { name: "ข้ามไปเนื้อหา" });
    await expect(skipLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
  }
});

test("keyboard users can open and cancel the manual form without losing their place", async ({ page }) => {
  await page.goto("/tracker/");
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

test("the guide link opens the Tracker from the landing page", async ({ page }) => {
  await page.goto("/#how");
  const guideAction = page.locator("#how").getByRole("link", { name: "เปิดตัวติดตาม" });
  await guideAction.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/tracker\/$/);
  await expect(page.getByRole("heading", { name: "ตัวติดตามบิลสมาชิก" })).toBeVisible();
});

test("the landing example and tracker stay within a narrow dark viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("/");
  const brandHeight = await page.getByRole("link", { name: "WhatSubb" }).evaluate(
    (link) => link.getBoundingClientRect().height,
  );
  expect(brandHeight).toBeGreaterThanOrEqual(44);
  await page.getByRole("button", { name: "ลองเพิ่ม YouTube" }).click();
  await expect(page.getByText("฿667.00")).toBeVisible();
  await expect(page.getByRole("button", { name: "เอา YouTube ออก" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.goto("/tracker/");
  await page.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await page.getByLabel("ชื่อบริการ").fill("VeryLongSubscriptionName".repeat(4));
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
