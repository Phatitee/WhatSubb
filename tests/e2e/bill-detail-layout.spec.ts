import { expect, test } from "@playwright/test";
import { bill, mockApp } from "./app-fixtures";

test("a narrow bill keeps the month and category whole", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await mockApp(page, { bills: [bill(1, "StreamBox", 15900, "2026-12-28")] });
  await page.goto("/app/bills/");
  await page.getByRole("button", { name: /StreamBox/ }).first().click();
  const facts = page.locator('dialog[aria-labelledby="bill-detail-name"] .pulse-info-grid').first();
  await expect(facts).toContainText("28 December 2026");
  for (const word of ["December", "Subscriptions"]) {
    const lines = await facts.evaluate((grid, text) => {
      const nodes = document.createTreeWalker(grid, NodeFilter.SHOW_TEXT);
      while (nodes.nextNode()) {
        const index = nodes.currentNode.textContent!.indexOf(text);
        if (index < 0) continue;
        const range = new Range();
        range.setStart(nodes.currentNode, index);
        range.setEnd(nodes.currentNode, index + text.length);
        return range.getClientRects().length;
      }
      return 0;
    }, word);
    expect(lines, word).toBe(1);
  }
  expect(await facts.evaluate((grid) => grid.scrollWidth <= grid.clientWidth)).toBe(true);
});

test("all Thai bill detail actions fit inside the sheet at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.addInitScript(() => localStorage.setItem("whatsubb.locale", "th"));
  await mockApp(page, { bills: [bill(1, "StreamBox", 15900, "2026-12-28")] });
  await page.goto("/app/bills/");
  await page.getByRole("button", { name: /StreamBox/ }).first().click();
  const sheet = page.locator('dialog[aria-labelledby="bill-detail-name"] .pulse-dialog-sheet').first();
  await expect(sheet).toContainText("แก้ไขบิล");
  const bar = sheet.locator(".pulse-dialog-bar").first();
  await expect(bar.getByRole("button")).toHaveCount(3);
  expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
