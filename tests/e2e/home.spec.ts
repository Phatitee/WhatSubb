import { expect, test } from "@playwright/test";
import { bill, mockApp, OWNER } from "./app-fixtures";

test.use({ timezoneId: "Asia/Bangkok" });

for (const locale of ["en", "th"] as const) {
  const thai = locale === "th";
  const headline = thai ? "ยังต้องจ่ายเดือนนี้" : "Left to pay this month";
  const estimate = thai ? "ประมาณ" : "Est.";

  for (const trial of [false, true]) {
    test(`C-22 Home in ${locale} separates overdue amounts and labels the next variable ${trial ? "trial charge" : "bill"}`, async ({ page }) => {
      await page.clock.setFixedTime(new Date("2026-12-27T12:00:00+07:00"));
      await mockApp(page, { bills: [
        { ...bill(1, "StreamBox", 41900, "2026-12-28"), cycle: "variable", trialEndDate: trial ? "2026-12-28" : null },
        { ...bill(2, "Cloud", 1200, "2026-12-30"), currency: "USD" },
        bill(3, "Water", 23000, "2026-12-23"),
        { ...bill(4, "Notes", 500, "2026-12-20"), currency: "USD" },
      ] });
      await page.route("**/api/v1/me", route => route.fulfill({ json: { ...OWNER, locale } }));
      await page.goto("/app/");
      const summary = page.locator(".pulse-home-summary");
      const forecast = page.locator(".pulse-home-forecast summary");
      const next = page.locator('.pulse-home-schedule [data-next="true"]');
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(next).toContainText("StreamBox");
        await expect(next).toHaveAttribute("data-tone", trial ? "trial" : "charge");
        if (trial) {
          const badge = await next.locator(".pulse-badge-trial").boundingBox();
          const price = await next.locator(".pulse-bill-price").boundingBox();
          expect(price!.x - badge!.x - badge!.width).toBeGreaterThanOrEqual(6);
        }
        await expect(next).toContainText(estimate);
        await expect(next).toHaveAccessibleDescription(estimate);
        expect((await next.innerText()).split(estimate)).toHaveLength(2);
        for (const [currency, remaining, overdue] of [
          ["THB", thai ? "419.00 บาท" : "฿419.00", thai ? "230.00 บาท" : "฿230.00"],
          ["USD", thai ? "12.00 USD" : "$12.00", thai ? "5.00 USD" : "$5.00"],
        ]) {
          await summary.getByRole("button", { name: currency }).click();
          await expect(summary.locator("#pulse-remaining-title")).toHaveText(headline);
          await expect(summary.locator(".pulse-hero-amount")).toHaveText(remaining);
          await expect(summary.locator(".pulse-cash > div").filter({ hasText: thai ? "เกินกำหนด (แยกต่างหาก)" : "Overdue (separate)" })).toContainText(overdue);
          await expect(forecast).toContainText(`${headline} · ${remaining}`);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
          for (const area of [next, summary, forecast]) {
            expect(await area.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
          }
        }
      }
    });
  }
}
