import { test } from "@playwright/test";
import { longSchedule, mockApp } from "../tests/e2e/app-fixtures";

// Temporary diagnostics for PR #18. Prints what moves when the overlay opens at 1440px.
test("diag overlay shift", async ({ page }) => {
  test.skip((process.env.SHOT_SET ?? "after") !== "after");
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.addInitScript(() => localStorage.setItem("whatsubb.installGuide.v1", JSON.stringify({ optedOut: true })));
  await mockApp(page, { bills: longSchedule() });
  await page.goto("/app/bills/");
  await page.locator(".billList article").nth(13).waitFor();
  await page.getByLabel("Search bills").fill("Service");
  await page.evaluate(() => window.scrollTo(0, 400));
  await page.waitForTimeout(300);
  const snap = () =>
    page.evaluate(() => {
      const els = Array.from(document.querySelectorAll("header, main, main > *, .billList article, footer"));
      return {
        scrollY: window.scrollY,
        inner: window.innerWidth,
        client: document.documentElement.clientWidth,
        rows: els.map((el, i) => {
          const r = el.getBoundingClientRect();
          return `${i}:${el.tagName}.${String(el.className).slice(0, 30)} y=${r.y.toFixed(1)} h=${r.height.toFixed(1)}`;
        }),
      };
    });
  const before = await snap();
  await page.locator(".pulse-header-actions").getByRole("button", { name: "Add bill" }).click();
  await page.getByRole("dialog", { name: "Add a bill" }).waitFor();
  await page.waitForTimeout(400);
  const after = await snap();
  console.log("DIAG before", JSON.stringify({ ...before, rows: undefined }), "after", JSON.stringify({ ...after, rows: undefined }));
  before.rows.forEach((row, i) => {
    if (row !== after.rows[i]) console.log("DIAG", row, "=>", after.rows[i]);
  });
  const html = await page.evaluate(() => ({ cls: document.documentElement.className, overflow: getComputedStyle(document.documentElement).overflow, active: document.activeElement?.outerHTML.slice(0, 120) }));
  console.log("DIAG html", JSON.stringify(html));
});
