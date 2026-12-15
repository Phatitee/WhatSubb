import { expect, test } from "@playwright/test";

test("[BR-01, BR-02, BR-05] add, edit, and delete a manual subscription", async ({ page }) => {
  await page.goto("/tracker/");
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
  await expect(page.getByRole("button", { name: "แก้ไข Cloud storage" })).toHaveCount(0);
});

test("[BR-05] opens confirmed subscriptions stored by the previous prototype", async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("whatsubb.bills.v2") !== null) return;
    localStorage.setItem("whatsubb.bills.v1", JSON.stringify([
      {
        id: "confirmed",
        name: "Old subscription",
        amount: 10,
        currency: "USD",
        cycle: "monthly",
        status: "confirmed",
      },
      {
        id: "candidate",
        name: "Unconfirmed subscription",
        amount: 50,
        currency: "THB",
        cycle: "monthly",
        status: "pending",
      },
    ]));
  });

  await page.goto("/tracker/");
  await expect(page.getByRole("button", { name: "แก้ไข Old subscription" })).toBeVisible();
  await expect(page.getByText("Unconfirmed subscription", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "เฉลี่ยต่อเดือน" })).toContainText("$10.00");
  expect(await page.evaluate(() => localStorage.getItem("whatsubb.bills.v1"))).toBeNull();

  await page.reload();
  await expect(page.getByRole("button", { name: "แก้ไข Old subscription" })).toBeVisible();
  await expect(page.getByText("Unconfirmed subscription", { exact: true })).toHaveCount(0);
});

test("[BR-05] keeps form input after a failed storage write so the user can retry", async ({ page }) => {
  await page.addInitScript(() => {
    const write = Storage.prototype.setItem;
    let failNextBillWrite = true;

    Storage.prototype.setItem = function (key, value) {
      if (key === "whatsubb.bills.v2" && failNextBillWrite) {
        failNextBillWrite = false;
        throw new DOMException("Storage quota reached", "QuotaExceededError");
      }
      write.call(this, key, value);
    };
  });

  await page.goto("/tracker/");
  const saveError = page.getByRole("alert").filter({ hasText: "บันทึกไม่สำเร็จ" });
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
  await page.goto("/tracker/");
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
  await page.goto("/tracker/");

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
