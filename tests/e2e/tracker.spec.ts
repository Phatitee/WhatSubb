import { expect, test, type Page } from "@playwright/test";

type StoredBill = {
  id: string;
  name: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  cycle: string;
  category: string;
  logo: string | null;
  remindersEnabled: boolean;
  reminderOffsets: number[];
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

type StoredPayment = {
  id: string;
  subscriptionId: string;
  scheduledDueDate: string | null;
  paidOn: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  createdAt: string;
  previousNextBillingDate: string | null;
};

async function installMockAccountApi(
  page: Page,
  options: { failFirstPost?: boolean } = {},
) {
  const bills: StoredBill[] = [];
  const paymentsBySub = new Map<string, StoredPayment[]>();
  const account = {
    id: "11111111-1111-4111-8111-111111111111",
    email: "ploy@example.test",
    name: "Ploy",
    emailVerified: true,
    timezone: "Asia/Bangkok",
    remindersEnabled: true,
  };
  let signedIn = true;
  let failNextPost = Boolean(options.failFirstPost);
  let seq = 1;
  let paySeq = 1;

  await page.route("**/api/v1/logos*", async (route) => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#1E5A0A"/></svg>';
    await route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: svg,
    });
  });

  await page.route("**/api/v1/me/data", async (route) => {
    if (route.request().method() === "DELETE") {
      bills.length = 0;
      paymentsBySub.clear();
      await route.fulfill({ status: 204, body: "" });
      return;
    }
    await route.fulfill({ status: 405, body: "" });
  });

  await page.route("**/api/v1/me", async (route) => {
    const method = route.request().method();
    if (!signedIn) {
      await route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
      return;
    }
    if (method === "PATCH") {
      const patch = route.request().postDataJSON();
      if (typeof patch.remindersEnabled === "boolean") account.remindersEnabled = patch.remindersEnabled;
      if (typeof patch.timezone === "string") account.timezone = patch.timezone;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(account),
      });
      return;
    }
    if (method === "DELETE") {
      signedIn = false;
      bills.length = 0;
      await route.fulfill({ status: 204, body: "" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(account),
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
        category: input.category ?? "other",
        logo: input.logo ?? null,
        remindersEnabled: input.remindersEnabled ?? true,
        reminderOffsets: input.reminderOffsets ?? [3],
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

  await page.route("**/api/v1/subscriptions/*/payments**", async (route) => {
    const method = route.request().method();
    const url = new URL(route.request().url());
    const parts = url.pathname.split("/").filter(Boolean);
    const subIdx = parts.indexOf("subscriptions");
    const id = parts[subIdx + 1];
    const tail = parts[subIdx + 3];
    const bill = bills.find((b) => b.id === id);
    if (!bill) {
      await route.fulfill({ status: 404, body: "{}" });
      return;
    }
    const list = paymentsBySub.get(id) ?? [];
    if (method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(list),
      });
      return;
    }
    if (method === "POST" && !tail) {
      const input = route.request().postDataJSON();
      const prevDate = bill.nextBillingDate;
      const payment: StoredPayment = {
        id: `10000000-0000-4000-8000-${String(paySeq++).padStart(12, "0")}`,
        subscriptionId: id,
        scheduledDueDate: input.dueDate ?? prevDate,
        paidOn: input.paidOn,
        amountInMinorUnits: input.amountInMinorUnits ?? bill.amountInMinorUnits,
        currency: bill.currency,
        createdAt: new Date().toISOString(),
        previousNextBillingDate: prevDate,
      };
      list.unshift(payment);
      paymentsBySub.set(id, list);
      if (prevDate === "2028-01-31") {
        bill.nextBillingDate = "2028-02-29";
      } else if (prevDate) {
        const d = new Date(prevDate + "T00:00:00Z");
        d.setUTCMonth(d.getUTCMonth() + 1);
        bill.nextBillingDate = d.toISOString().slice(0, 10);
      }
      bill.version += 1;
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        headers: { etag: `"${bill.version}"` },
        body: JSON.stringify({ idempotent: false, payment, subscription: bill }),
      });
      return;
    }
    if ((method === "POST" && tail === "undo") || method === "DELETE") {
      const removed = list.shift();
      if (!removed) {
        await route.fulfill({ status: 404, body: "{}" });
        return;
      }
      bill.nextBillingDate = removed.previousNextBillingDate;
      bill.version += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { etag: `"${bill.version}"` },
        body: JSON.stringify({ undonePayment: removed, subscription: bill }),
      });
    }
  });

  await page.route("**/api/v1/subscriptions/*/reminders", async (route) => {
    const url = new URL(route.request().url());
    const parts = url.pathname.split("/").filter(Boolean);
    const id = parts[parts.indexOf("subscriptions") + 1];
    const bill = bills.find((b) => b.id === id);
    if (!bill) {
      await route.fulfill({ status: 404, body: "{}" });
      return;
    }
    if (route.request().method() === "PUT") {
      const patch = route.request().postDataJSON();
      if (typeof patch.remindersEnabled === "boolean") bill.remindersEnabled = patch.remindersEnabled;
      if (Array.isArray(patch.reminderOffsets)) bill.reminderOffsets = patch.reminderOffsets;
      bill.version += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { etag: `"${bill.version}"` },
        body: JSON.stringify({
          version: bill.version,
          remindersEnabled: bill.remindersEnabled,
          accountRemindersEnabled: account.remindersEnabled,
          reminderOffsets: bill.reminderOffsets,
        }),
      });
    }
  });
}

test("[BR-01, BR-02, BR-05] add, edit, and delete a manual subscription", async ({
  page,
}) => {
  await installMockAccountApi(page);
  await page.goto("/app/");
  const summary = page.getByRole("region", { name: "Monthly average" });

  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("Cloud storage");
  await page.getByLabel("Amount per bill").fill("1200");
  await page.getByLabel("Billing cycle").selectOption("annual");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(summary).toContainText("฿100.00");

  await page.goto("/app/bills/");
  await page.getByRole("button", { name: "Edit Cloud storage" }).click();
  await page.getByLabel("Amount per bill").fill("2400");
  await page.getByRole("button", { name: "Save bill" }).click();

  await page.goto("/app/");
  await expect(page.getByRole("region", { name: "Monthly average" })).toContainText("฿200.00");

  await page.goto("/app/bills/");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete Cloud storage" }).click();
  await expect(
    page.getByRole("button", { name: "Edit Cloud storage" }),
  ).toHaveCount(0);

  await page.goto("/app/");
  await expect(page.getByRole("region", { name: "Monthly average" })).toContainText("฿0.00");
});

test("[BR-05] keeps form input after a failed save so the user can retry", async ({
  page,
}) => {
  await installMockAccountApi(page, { failFirstPost: true });
  await page.goto("/app/");
  const saveError = page
    .getByRole("alert")
    .filter({ hasText: "Couldn’t save" });
  const summary = page.getByRole("region", { name: "Monthly average" });
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("Music");
  await page.getByLabel("Amount per bill").fill("139");
  await page.getByRole("button", { name: "Save bill" }).click();

  await expect(saveError).toBeVisible();
  await expect(page.getByLabel("Bill name")).toHaveValue("Music");
  await expect(page.getByLabel("Amount per bill")).toHaveValue("139");
  await expect(summary).toContainText("฿0.00");

  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(saveError).toHaveCount(0);
  await expect(summary).toContainText("฿139.00");
});

test("[C-03] adds and displays all billing cycle types with accurate monthly averages", async ({ page }) => {
  await installMockAccountApi(page);
  await page.goto("/app/");
  const summary = page.getByRole("region", { name: "Monthly average" });

  // Weekly 100 THB -> 433.33 THB/month
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("ค่าเรียนพิเศษ");
  await page.getByLabel("Billing cycle").selectOption("weekly");
  await page.getByLabel("Amount per bill").fill("100");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(summary).toContainText("฿433.33");

  // Every 3 months 900 THB -> +300.00 = 733.33 THB/month
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("ไส้กรองน้ำ");
  await page.getByLabel("Billing cycle").selectOption("every_n_months");
  await page.getByLabel("Amount per bill").fill("900");
  await page.getByLabel("Every how many months (N)").fill("3");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(summary).toContainText("฿733.33");

  // Variable with 3 recent amounts (1200, 1500, 1800) -> +1500.00 = 2,233.33 THB/month + "Estimate"
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("ค่าไฟ");
  await page.getByLabel("Billing cycle").selectOption("variable");
  await page.getByLabel("Recent bill 1").fill("1200");
  await page.getByLabel("Recent bill 2").fill("1500");
  await page.getByLabel("Recent bill 3").fill("1800");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(summary).toContainText("฿2,233.33");

  // Custom dates (May 15 = 15,000, Nov 15 = 15,000 -> +2,500.00 = 4,733.33 THB/month)
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("ค่าเทอม");
  await page.getByLabel("Billing cycle").selectOption("custom_dates");
  await page.getByLabel("Amount (entry 1)").fill("15000");
  await page.getByLabel("Amount (entry 2)").fill("15000");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(summary).toContainText("฿4,733.33");

  // Installments (closed: 10/10 -> excluded from average)
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("ผ่อนประกันรถ");
  await page.getByLabel("Billing cycle").selectOption("installments");
  await page.getByLabel("Amount per bill").fill("1800");
  await page.getByLabel("Total installments").fill("10");
  await page.getByLabel("Installments paid").fill("10");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(summary).toContainText("฿4,733.33");

  // One-time 5,000 THB due in the future -> excluded from average, shown in bill list
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("ซ่อมรถ");
  await page.getByLabel("Billing cycle").selectOption("one_time");
  await page.getByLabel("Amount per bill").fill("5000");
  await page.getByLabel("Next billing date").fill("2099-12-20");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(summary).toContainText("฿4,733.33");

  // Verify all cycle metadata on /app/bills/
  await page.goto("/app/bills/");
  await expect(page.locator(".billList article").filter({ hasText: "ค่าไฟ" })).toContainText("Estimate");
  await expect(page.locator(".billList article").filter({ hasText: "ค่าเทอม" })).toContainText("2 dates per year");
  await expect(page.locator(".billList article").filter({ hasText: "ผ่อนประกันรถ" })).toContainText("Closed");
  await expect(page.locator(".billList article").filter({ hasText: "ซ่อมรถ" })).toContainText("20 December 2099");
  await expect(page.getByRole("button", { name: "Edit ค่าเทอม" })).toBeVisible();
});

test("[C-04] stores trial end date separately from first charge date and shows trial in agenda at 320px", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2028-02-01T12:00:00"));
  await page.setViewportSize({ width: 320, height: 640 });
  await installMockAccountApi(page);
  await page.goto("/app/");

  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("Streaming Trial");
  await page.getByLabel("Amount per bill").fill("349");
  await page.getByLabel("Trial end date").fill("2028-02-15");
  await page.getByLabel("Next billing date").fill("2028-02-10");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Trial end date cannot be after the next billing date.");

  await page.getByLabel("Trial end date").fill("2028-02-08");
  await page.getByLabel("Next billing date").fill("2028-02-10");
  await page.getByRole("button", { name: "Save bill" }).click();

  const schedule = page.getByRole("region", { name: "Upcoming schedule" });
  await expect(schedule).toContainText("Streaming Trial");
  await expect(schedule).toContainText("Trial ends");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.goto("/app/bills/");
  await expect(page.locator(".billList article").filter({ hasText: "Streaming Trial" })).toContainText("Trial ends 8 February 2028");
  await expect(page.locator(".billList article").filter({ hasText: "Streaming Trial" })).toContainText("First charge 10 February 2028");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("[C-22, C-24] shows summary above week-strip schedule, opens bill detail, and navigates full /app/calendar/", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2028-01-31T12:00:00"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 720 });
  await installMockAccountApi(page);
  await page.goto("/app/");
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("Netflix");
  await page.getByLabel("Amount per bill").fill("249");
  await page.getByLabel("Next billing date").fill("2028-01-31");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(page.getByLabel("Bill name")).toHaveCount(0);

  // Spending summary appears above the upcoming schedule strip on mobile
  const summaryBox = await page.getByRole("region", { name: "Monthly average" }).boundingBox();
  const schedule = page.getByRole("region", { name: "Upcoming schedule" });
  const scheduleBox = await schedule.boundingBox();
  expect(summaryBox!.y).toBeLessThan(scheduleBox!.y);

  // Horizontal 7-day strip + bill detail modal with keyboard & reduced motion
  const weekGroup = schedule.getByRole("group", { name: "Week days" });
  await expect(weekGroup.locator("button")).toHaveCount(7);
  await expect(weekGroup.getByRole("button", { name: /31 January 2028/ })).toHaveAttribute("aria-pressed", "true");

  const january = schedule.getByRole("button", { name: "View Netflix on 31 January 2028" });
  await expect(january.locator("img")).toHaveAttribute("src", "/brands/netflix.svg");
  await january.focus();
  await page.keyboard.press("Enter");
  const detail = page.getByRole("dialog", { name: "Netflix" });
  await expect(detail).toBeVisible();
  await expect(detail).toContainText("฿249.00");
  expect(await detail.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
  await page.keyboard.press("Escape");
  await expect(january).toBeFocused();

  // 12-month forecast links directly to the full month calendar route
  const forecast = page.getByRole("region", { name: "12-month forecast" });
  await expect(forecast.locator("[data-month]")).toHaveCount(12);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await forecast.locator('[data-month="2028-03-01"] a').click();
  await expect(page).toHaveURL(/\/app\/calendar\/\?month=2028-03-01$/);
  const fullCal = page.locator(".pulse-calendar-full");
  await expect(fullCal.getByRole("heading", { name: "March 2028" })).toBeVisible();
  await expect(fullCal.getByRole("button", { name: "View Netflix on 31 March 2028" })).toBeVisible();
  await fullCal.getByRole("button", { name: "Previous month" }).click();
  await expect(fullCal.getByRole("heading", { name: "February 2028" })).toBeVisible();
  await expect(fullCal.getByRole("button", { name: "View Netflix on 29 February 2028" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("[C-05, C-08, Logos] filters by category on /app/bills/, saves a tier-2 domain logo, marks paid and undoes payment", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2028-01-31T12:00:00"));
  await installMockAccountApi(page);
  await page.goto("/app/");

  // Add Netflix in Subscriptions
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("Netflix");
  await page.getByLabel("Category").selectOption("subscription");
  await page.getByLabel("Amount per bill").fill("349");
  await page.getByLabel("Next billing date").fill("2028-01-31");
  await page.getByRole("button", { name: "Save bill" }).click();

  // Add Electricity in Home & utilities with a tier-2 website domain logo
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("Electricity");
  await page.getByLabel("Category").selectOption("home_utilities");
  await page.getByLabel("Amount per bill").fill("1500");
  await page.getByLabel("Next billing date").fill("2028-02-05");
  await page.getByText("Change logo").click();
  await page.getByLabel("Logo source").selectOption("domain");
  await page.getByLabel("Provider website domain").fill("mea.or.th");
  await page.getByRole("button", { name: "Save bill" }).click();

  // Open Netflix detail from schedule, mark as paid -> Paid confirmation + advanced next due date, then undo
  const schedule = page.getByRole("region", { name: "Upcoming schedule" });
  await schedule.getByRole("button", { name: "View Netflix on 31 January 2028" }).click();
  const detail = page.getByRole("dialog", { name: "Netflix" });
  await detail.getByRole("button", { name: "Mark as paid" }).click();
  await expect(detail).toContainText("Paid");
  await expect(detail).toContainText("Next due 29 February 2028");
  await detail.getByRole("button", { name: "Undo payment" }).click();
  await expect(detail.getByRole("button", { name: "Mark as paid" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Visit /app/bills/ to verify domain logo, category filter bar, and search
  await page.getByRole("link", { name: "View all 2 bills" }).click();
  await expect(page).toHaveURL(/\/app\/bills\/$/);
  const elecRow = page.locator(".billList article").filter({ hasText: "Electricity" });
  await expect(elecRow.locator("img")).toHaveAttribute("src", "/api/v1/logos?domain=mea.or.th");

  const filter = page.getByRole("group", { name: "Filter bills by category" });
  await filter.getByRole("button", { name: /Home & utilities/ }).click();
  await expect(page.locator(".billList article")).toHaveCount(1);
  await expect(page.locator(".billList article").first()).toContainText("Electricity");
  await filter.getByRole("button", { name: /All/ }).click();
  await expect(page.locator(".billList article")).toHaveCount(2);

  await page.getByLabel("Search bills").fill("Netflix");
  await expect(page.locator(".billList article")).toHaveCount(1);
  await page.getByLabel("Search bills").fill("");
  await expect(page.locator(".billList article")).toHaveCount(2);

  // Calendar tab opens the dedicated full calendar route
  await page.goto("/app/");
  await page.getByRole("region", { name: "Upcoming schedule" }).getByRole("link", { name: "Open full calendar" }).click();
  await expect(page).toHaveURL(/\/app\/calendar\//);
  await expect(page.getByRole("heading", { name: "Bill calendar" })).toBeVisible();
});

test("[C-19, C-20] manages reminder toggles, preview, and confirmed data/account deletion on /app/account/", async ({ page }) => {
  await installMockAccountApi(page);
  await page.goto("/app/");
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Bill name").fill("Netflix");
  await page.getByLabel("Amount per bill").fill("349");
  await page.getByLabel("Next billing date").fill("2028-02-10");
  await page.getByRole("button", { name: "Save bill" }).click();

  await page.goto("/app/account/");
  await expect(page.getByRole("heading", { name: "Account & reminders" })).toBeVisible();
  await expect(page.getByText("WhatSubb reminder: Netflix due on 2028-02-10")).toBeVisible();

  // Toggle account reminders off and per-bill reminder off
  await page.getByLabel("Enable account email reminders").uncheck();
  await expect(page.getByRole("status")).toContainText("Email reminders paused.");
  await page.getByLabel("Email reminders for Netflix").uncheck();
  await expect(page.getByRole("status")).toContainText("Reminders turned off for Netflix.");

  // Delete all data with confirmation
  await page.getByRole("button", { name: "Delete all data" }).click();
  const confirmDataBtn = page.getByRole("button", { name: "Confirm delete all data" });
  await expect(confirmDataBtn).toBeDisabled();
  await page.getByPlaceholder("DELETE DATA").fill("DELETE DATA");
  await confirmDataBtn.click();
  await expect(page.getByRole("status")).toContainText("All bills, payment history, and scheduled reminders were deleted.");

  // Delete account with confirmation -> redirects to /login/
  await page.getByRole("button", { name: "Delete account" }).click();
  const confirmAccountBtn = page.getByRole("button", { name: "Confirm delete account" });
  await expect(confirmAccountBtn).toBeDisabled();
  await page.getByPlaceholder("DELETE ACCOUNT").fill("DELETE ACCOUNT");
  await confirmAccountBtn.click();
  await expect(page).toHaveURL(/\/login\/$/);
});
