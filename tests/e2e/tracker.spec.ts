import { expect, test, type Page } from "@playwright/test";

type StoredBill = {
  id: string;
  name: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  cycle: "monthly" | "annual";
  nextBillingDate: string | null;
  nextBillingDateSource: string | null;
  trialEndDate: string | null;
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
