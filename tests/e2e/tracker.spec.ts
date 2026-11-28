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
