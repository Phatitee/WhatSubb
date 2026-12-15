import { expect, test, type Page } from "@playwright/test";

type StoredBill = {
  id: string;
  name: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  cycle: string;
  nextBillingDate: string | null;
  nextBillingDateSource: string | null;
  trialEndDate: string | null;
  cycleInterval: number | null;
  installmentsTotal: number | null;
  installmentsPaid: number | null;
  variableRecentAmounts: number[] | null;
  customDates: { month: number; day: number; amountInMinorUnits: number }[] | null;
  version: number;
};

async function installMockAccountApi(
  page: Page,
  options: { failFirstPost?: boolean } = {},
) {
  const bills: StoredBill[] = [];
  let failNextPost = Boolean(options.failFirstPost);
  let seq = 1;

  await page.route("**/api/v1/me", async (route) => {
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
    const method = route.request().method();
    if (method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(bills),
      });
      return;
    }
    if (method === "POST") {
      if (failNextPost) {
        failNextPost = false;
        await route.fulfill({ status: 503, body: "Unavailable" });
        return;
      }
      const input = route.request().postDataJSON();
      const created: StoredBill = {
        id: `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`,
        name: input.name,
        amountInMinorUnits: input.amountInMinorUnits,
        currency: input.currency,
        cycle: input.cycle,
        nextBillingDate: input.nextBillingDate ?? null,
        nextBillingDateSource: input.nextBillingDateSource ?? null,
        trialEndDate: input.trialEndDate ?? null,
        cycleInterval: input.cycleInterval ?? null,
        installmentsTotal: input.installmentsTotal ?? null,
        installmentsPaid: input.installmentsPaid ?? null,
        variableRecentAmounts: input.variableRecentAmounts ?? null,
        customDates: input.customDates ?? null,
        version: 1,
      };
      bills.push(created);
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        headers: { etag: '"1"' },
        body: JSON.stringify(created),
      });
    }
  });

  await page.route("**/api/v1/subscriptions/*", async (route) => {
    const method = route.request().method();
    const id = route.request().url().split("/").pop()!;
    const idx = bills.findIndex((b) => b.id === id);
    if (idx === -1) {
      await route.fulfill({ status: 404, body: "{}" });
      return;
    }
    if (method === "PATCH") {
      const patch = route.request().postDataJSON();
      bills[idx] = {
        ...bills[idx],
        ...patch,
        version: bills[idx].version + 1,
      };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { etag: `"${bills[idx].version}"` },
        body: JSON.stringify(bills[idx]),
      });
      return;
    }
    if (method === "DELETE") {
      bills.splice(idx, 1);
      await route.fulfill({ status: 204, body: "" });
    }
  });
}

test("[BR-01, BR-02, BR-05] add, edit, and delete a manual subscription", async ({
  page,
}) => {
  await installMockAccountApi(page);
  await page.goto("/app/");
  const summary = page.getByRole("region", { name: "เฉลี่ยต่อเดือน" });

  await page.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await page.getByLabel("ชื่อบริการ").fill("Cloud storage");
  await page.getByLabel("ยอดต่อรอบ").fill("1200");
  await page.getByLabel("รอบบิล").selectOption("annual");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await expect(summary).toContainText("฿100.00");

  await page.reload();
  await page.getByRole("button", { name: "แก้ไข Cloud storage" }).click();
  await page.getByLabel("ยอดต่อรอบ").fill("2400");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await expect(summary).toContainText("฿200.00");

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "ลบ Cloud storage" }).click();
  await expect(summary).toContainText("฿0.00");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "แก้ไข Cloud storage" }),
  ).toHaveCount(0);
});

test("[BR-05] keeps form input after a failed save so the user can retry", async ({
  page,
}) => {
  await installMockAccountApi(page, { failFirstPost: true });
  await page.goto("/app/");
  const saveError = page
    .getByRole("alert")
    .filter({ hasText: "บันทึกไม่สำเร็จ" });
  const summary = page.getByRole("region", { name: "เฉลี่ยต่อเดือน" });
  await page.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await page.getByLabel("ชื่อบริการ").fill("Music");
  await page.getByLabel("ยอดต่อรอบ").fill("139");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();

  await expect(saveError).toBeVisible();
  await expect(page.getByLabel("ชื่อบริการ")).toHaveValue("Music");
  await expect(page.getByLabel("ยอดต่อรอบ")).toHaveValue("139");
  await expect(summary).toContainText("฿0.00");

  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await expect(saveError).toHaveCount(0);
  await expect(summary).toContainText("฿139.00");
});

test("[C-03] adds and displays all billing cycle types with accurate monthly averages", async ({ page }) => {
  await installMockAccountApi(page);
  await page.goto("/app/");
  const summary = page.getByRole("region", { name: "เฉลี่ยต่อเดือน" });
  const upcoming = page.locator(".upcoming");

  // Weekly 100 THB -> 433.33 THB/month
  await page.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await page.getByLabel("ชื่อบริการ").fill("ค่าเรียนพิเศษ");
  await page.getByLabel("รอบบิล").selectOption("weekly");
  await page.getByLabel("ยอดต่อรอบ").fill("100");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await expect(summary).toContainText("฿433.33");

  // Every 3 months 900 THB -> +300.00 = 733.33 THB/month
  await page.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await page.getByLabel("ชื่อบริการ").fill("ไส้กรองน้ำ");
  await page.getByLabel("รอบบิล").selectOption("every_n_months");
  await page.getByLabel("ยอดต่อรอบ").fill("900");
  await page.getByLabel("ทุกกี่เดือน (N)").fill("3");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await expect(summary).toContainText("฿733.33");

  // Variable with 3 recent amounts (1200, 1500, 1800) -> +1500.00 = 2,233.33 THB/month + "ประมาณการ"
  await page.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await page.getByLabel("ชื่อบริการ").fill("ค่าไฟ");
  await page.getByLabel("รอบบิล").selectOption("variable");
  await page.getByLabel("รอบล่าสุดที่ 1").fill("1200");
  await page.getByLabel("รอบล่าสุดที่ 2").fill("1500");
  await page.getByLabel("รอบล่าสุดที่ 3").fill("1800");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await expect(summary).toContainText("฿2,233.33");
  await expect(page.locator(".billList article").filter({ hasText: "ค่าไฟ" })).toContainText("ประมาณการ");

  // Custom dates (May 15 = 15,000, Nov 15 = 15,000 -> +2,500.00 = 4,733.33 THB/month)
  await page.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await page.getByLabel("ชื่อบริการ").fill("ค่าเทอม");
  await page.getByLabel("รอบบิล").selectOption("custom_dates");
  await page.getByLabel("ยอด (รายการ 1)").fill("15000");
  await page.getByLabel("ยอด (รายการ 2)").fill("15000");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await expect(summary).toContainText("฿4,733.33");
  await expect(upcoming).toContainText("ค่าเทอม");

  // Installments (closed: 10/10 -> excluded from average)
  await page.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await page.getByLabel("ชื่อบริการ").fill("ผ่อนประกันรถ");
  await page.getByLabel("รอบบิล").selectOption("installments");
  await page.getByLabel("ยอดต่อรอบ").fill("1800");
  await page.getByLabel("จำนวนงวดทั้งหมด").fill("10");
  await page.getByLabel("จ่ายแล้วกี่งวด").fill("10");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await expect(summary).toContainText("฿4,733.33");
  await expect(page.locator(".billList article").filter({ hasText: "ผ่อนประกันรถ" })).toContainText("ปิดรายการ");

  // One-time 5,000 THB due in the future -> excluded from average, shown in upcoming
  await page.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await page.getByLabel("ชื่อบริการ").fill("ซ่อมรถ");
  await page.getByLabel("รอบบิล").selectOption("one_time");
  await page.getByLabel("ยอดต่อรอบ").fill("5000");
  await page.getByLabel("วันเรียกเก็บครั้งถัดไป").fill("2099-12-20");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await expect(summary).toContainText("฿4,733.33");
  await expect(upcoming).toContainText("ซ่อมรถ");

  // Reload and confirm all items persist cleanly
  await page.reload();
  await expect(summary).toContainText("฿4,733.33");
  await expect(page.getByRole("button", { name: "แก้ไข ค่าเทอม" })).toBeVisible();
});

test("[C-04] stores trial end date separately from first charge date and shows trial in upcoming at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await installMockAccountApi(page);
  await page.goto("/app/");

  await page.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await page.getByLabel("ชื่อบริการ").fill("Streaming Trial");
  await page.getByLabel("ยอดต่อรอบ").fill("349");
  await page.getByLabel("วันสิ้นสุดทดลองใช้").fill("2099-12-25");
  await page.getByLabel("วันเรียกเก็บครั้งถัดไป").fill("2099-12-20");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("วันสิ้นสุดทดลองใช้ต้องไม่หลังวันเริ่มเก็บเงินจริง");

  await page.getByLabel("วันสิ้นสุดทดลองใช้").fill("2099-12-18");
  await page.getByLabel("วันเรียกเก็บครั้งถัดไป").fill("2099-12-20");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();

  const upcoming = page.locator(".upcoming");
  await expect(upcoming).toContainText("Streaming Trial");
  await expect(upcoming).toContainText("ช่วงทดลองใช้");
  await expect(upcoming).toContainText("เริ่มเก็บจริง");
  await expect(page.locator(".billList article").filter({ hasText: "Streaming Trial" })).toContainText("ช่วงทดลองใช้");

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
