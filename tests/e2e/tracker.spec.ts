import { expect, test, type Page } from "@playwright/test";
import { openManualAddBill } from "./add-bill";

import { mixedSchedule } from "../mixed-schedule";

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
  options: { failFirstPost?: boolean; mixed?: boolean } = {},
) {
  const bills: StoredBill[] = options.mixed ? mixedSchedule().map((bill, index) => ({
    ...bill, id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    nextBillingDate: bill.nextBillingDate || null, nextBillingDateSource: bill.nextBillingDate ? "user-confirmed" : null,
    category: bill.category ?? "other", logo: null, remindersEnabled: true, reminderOffsets: [3],
    trialEndDate: null, cycleInterval: null, installmentsTotal: null, installmentsPaid: null,
    variableRecentAmounts: null, customDates: null, version: 1,
  })) : [];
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
      if (bill.cycle === "one_time") {
        bill.nextBillingDate = null;
        bill.nextBillingDateSource = null;
      } else if (prevDate === "2028-01-31") {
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

  await openManualAddBill(page);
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
  await expect(page.getByRole("button", { name: "Add your first bill" })).toBeVisible();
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
  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("Music");
  await page.getByLabel("Amount per bill").fill("139");
  await page.getByRole("button", { name: "Save bill" }).click();

  await expect(saveError).toBeVisible();
  await expect(page.getByLabel("Bill name")).toHaveValue("Music");
  await expect(page.getByLabel("Amount per bill")).toHaveValue("139");
  await expect(summary).toHaveCount(0);

  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(saveError).toHaveCount(0);
  await expect(summary).toContainText("฿139.00");
});

test("[C-03] adds and displays all billing cycle types with accurate monthly averages", async ({ page }) => {
  await installMockAccountApi(page);
  await page.goto("/app/");
  const summary = page.getByRole("region", { name: "Monthly average" });

  // Weekly 100 THB -> 433.33 THB/month
  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("ค่าเรียนพิเศษ");
  await page.getByLabel("Billing cycle").selectOption("weekly");
  await page.getByLabel("Amount per bill").fill("100");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(summary).toContainText("฿433.33");

  // Every 3 months 900 THB -> +300.00 = 733.33 THB/month
  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("ไส้กรองน้ำ");
  await page.getByLabel("Billing cycle").selectOption("every_n_months");
  await page.getByLabel("Amount per bill").fill("900");
  await page.getByLabel("Every how many months (N)").fill("3");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(summary).toContainText("฿733.33");

  // Variable with 3 recent amounts (1200, 1500, 1800) -> +1500.00 = 2,233.33 THB/month + "Estimate"
  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("ค่าไฟ");
  await page.getByLabel("Billing cycle").selectOption("variable");
  await page.getByLabel("Recent bill 1").fill("1200");
  await page.getByLabel("Recent bill 2").fill("1500");
  await page.getByLabel("Recent bill 3").fill("1800");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(summary).toContainText("฿2,233.33");

  // Custom dates (May 15 = 15,000, Nov 15 = 15,000 -> +2,500.00 = 4,733.33 THB/month)
  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("ค่าเทอม");
  await page.getByLabel("Billing cycle").selectOption("custom_dates");
  await page.getByLabel("Amount (entry 1)").fill("15000");
  await page.getByLabel("Amount (entry 2)").fill("15000");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(summary).toContainText("฿4,733.33");

  // Installments (closed: 10/10 -> excluded from average)
  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("ผ่อนประกันรถ");
  await page.getByLabel("Billing cycle").selectOption("installments");
  await page.getByLabel("Amount per bill").fill("1800");
  await page.getByLabel("Total installments").fill("10");
  await page.getByLabel("Installments paid").fill("10");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(summary).toContainText("฿4,733.33");

  // One-time 5,000 THB due in the future -> excluded from average, shown in bill list
  await openManualAddBill(page);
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

  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("Streaming Trial");
  await page.getByLabel("Amount per bill").fill("349");
  await page.getByText("More options").click();
  await page.getByLabel("Trial end date").fill("2028-02-15");
  await page.getByLabel("Next billing date").fill("2028-02-10");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(page.getByRole("dialog", { name: "Add manually" }).getByRole("alert")).toContainText("Trial end date cannot be after the next billing date.");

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
  await openManualAddBill(page);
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
  await expect(fullCal.getByRole("button", { name: "31 March 2028, Netflix" })).toBeVisible();
  await fullCal.getByRole("button", { name: "Previous month" }).click();
  await expect(fullCal.getByRole("heading", { name: "February 2028" })).toBeVisible();
  await expect(fullCal.getByRole("button", { name: "29 February 2028, Netflix" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("[C-05, C-08, Logos] filters by category on /app/bills/, saves a tier-2 domain logo, marks paid and undoes payment", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2028-01-31T12:00:00"));
  await installMockAccountApi(page);
  await page.goto("/app/");

  // Add Netflix in Subscriptions
  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("Netflix");
  await page.getByText("More options").click();
  await page.getByLabel("Category").selectOption("subscription");
  await page.getByLabel("Amount per bill").fill("349");
  await page.getByLabel("Next billing date").fill("2028-01-31");
  await page.getByRole("button", { name: "Save bill" }).click();

  // Add Electricity in Home & utilities with a tier-2 website domain logo
  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("Electricity");
  await page.getByText("More options").click();
  await page.getByLabel("Category").selectOption("home_utilities");
  await page.getByLabel("Amount per bill").fill("1500");
  await page.getByLabel("Next billing date").fill("2028-02-05");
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

  // Month opens the dedicated full calendar route
  await page.goto("/app/");
  await page.getByRole("navigation", { name: "Schedule view" }).getByRole("link", { name: "Month" }).click();
  await expect(page).toHaveURL(/\/app\/calendar\//);
  await expect(page.getByRole("heading", { name: "Bill calendar" })).toBeVisible();
});

test("[C-19, C-20] manages reminder toggles, preview, and confirmed data/account deletion on /app/account/", async ({ page }) => {
  await installMockAccountApi(page);
  await page.goto("/app/");
  await openManualAddBill(page);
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

async function openMixed(page: Page, path = "/app/") {
  await page.clock.setFixedTime(new Date("2026-12-17T10:00:00"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await installMockAccountApi(page, { mixed: true });
  await page.goto(path);
}

test("UX-01 UX-02 reconcile the three date ranges and isolate arrears by currency", async ({ page }) => {
  await openMixed(page);
  const summary = page.getByRole("region", { name: "Monthly average" });
  await expect(summary.locator(".pulse-hero-amount")).toHaveText("฿20,767.00");
  await expect(summary).toContainText("Left to pay this month");
  await expect(page.locator('[data-next="true"] .pulse-next-timing')).toHaveText("Due today");
  await expect(summary).toContainText("฿4,191.00");
  await expect(summary).toContainText("Due in the next 30 days");
  await expect(summary).toContainText("฿22,017.00");
  await expect(summary).toContainText("฿1,250.00");
  await expect(summary).toContainText("฿23,267.00");
  await summary.getByText("Categories", { exact: true }).click();
  await expect(summary).toContainText("฿1,200.00 ÷ 12");
  await expect(summary).toContainText("฿100.00");
  const forecast = page.getByRole("region", { name: "12-month forecast" });
  await expect(forecast).toContainText("Left to pay this month");
  await expect(forecast).toContainText("17 Dec – 31 Dec");
  await expect(forecast).toContainText("฿20,767.00");
  const schedule = page.getByRole("region", { name: "Upcoming schedule" });
  for (const group of ["Overdue", "Today", "Later"]) {
    await expect(schedule.getByRole("heading", { name: group, exact: true })).toBeVisible();
  }
  for (const date of ["15 December 2026", "15 January 2027"]) {
    await expect(schedule.getByRole("button", { name: "View Electricity on " + date })).toHaveCount(1);
  }
  await summary.getByRole("button", { name: "USD" }).click();
  await expect(summary).toContainText("$10.00");
  await expect(summary).not.toContainText("฿22,017.00");
  await page.goto("/app/calendar/");
  await expect(page.locator(".pulse-calendar-full")).toContainText("All scheduled charges this month");
  await expect(page.locator(".pulse-calendar-full")).toContainText("฿22,017.00");
  await expect(page.locator(".pulse-calendar-full")).toContainText("฿1,250.00");
});

test("UX-03 week paging moves the selected day across New Year and back", async ({ page }) => {
  await openMixed(page);
  const agenda = page.getByRole("region", { name: "Upcoming schedule" });
  await agenda.getByRole("button", { name: /^18 December/ }).click();
  const next = agenda.getByLabel("Next week");
  await next.click();
  await expect(agenda).toContainText("Nothing due on 25 December 2026");
  await expect(agenda).toContainText("21–27 Dec");
  await next.click();
  await expect(agenda).toContainText("Showing 1 January 2027");
  await agenda.getByLabel("Previous week").dblclick();
  await expect(agenda).toContainText("Showing 18 December 2026");
  await expect(agenda.getByRole("button", { name: /^View / })).toHaveCount(2);
  await agenda.getByRole("button", { name: "Today" }).click();
  await expect(agenda).toContainText("Showing 17 December 2026");
  await agenda.getByText("Show next 30 days").click();
  await expect(agenda.getByRole("button", { name: /^View / })).toHaveCount(8);
});

test("UX-04 agenda starts above the dock and keyboard focus stays clear", async ({ page }) => {
  await openMixed(page);
  for (const [width, height] of [[390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height });
    await page.reload();
    const rows = page.getByRole("button", { name: /^View .* on / });
    await expect(rows).toHaveCount(8);
    const dock = (await page.getByRole("navigation", { name: "Mobile navigation" }).boundingBox())!;
    const last = (await rows.nth(width === 390 ? 1 : 0).boundingBox())!;
    expect(last.y + last.height).toBeLessThan(dock.y);
    await rows.first().focus();
    for (const row of await rows.all()) {
      await expect(row).toBeFocused();
      await expect.poll(async () => {
        const box = (await row.boundingBox())!;
        return box.y + box.height;
      }).toBeLessThan(dock.y);
      await page.keyboard.press("Tab");
    }
  }
});

test("UX-11 Undo has readable contrast and restores the original bill exactly once", async ({ page }) => {
  await openMixed(page, "/app/bills/");
  const writes: string[] = [];
  page.on("request", req => {
    if (req.url().includes("/payments") && req.method() !== "GET") writes.push(req.method());
  });
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    await page.getByLabel("Mark Netflix paid").click();
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toHaveCSS("color", "rgb(13, 20, 14)");
    await expect(undo).toHaveCSS("background-color", "rgb(198, 255, 61)");
    const box = (await undo.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    if (width === 390) expect(box.y + box.height).toBeLessThan((await page.locator(".pulse-mobile-nav").boundingBox())!.y);
    await undo.press("Enter");
    await expect(page.getByText(/Due 17 December 2026/).first()).toBeVisible();
    await expect(undo).toHaveCount(0);
    expect(writes.splice(0)).toEqual(["POST", "DELETE"]);
  }
  await page.goto("/app/");
  await expect(page.getByLabel("View Netflix on 17 December 2026")).toBeVisible();
  await expect(page.getByText("฿23,267.00")).toBeVisible();
});

test("UX-12 paid detail replaces the old schedule and Undo clears history", async ({ page }) => {
  await openMixed(page, "/app/bills/");
  await page.locator(".pulse-bills-row-main").filter({ hasText: "Netflix" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Mark as paid" }).click();
  await expect(dialog).toContainText("Recorded as paid on 17 Dec");
  await expect(dialog).toContainText("Next due 17 January 2027");
  await expect(dialog).not.toContainText("Netflix takes");
  await expect(dialog.getByText("Due date", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("Scheduled for 17 Dec")).toHaveCount(1);
  await dialog.getByText("Undo payment").click();
  await expect(dialog.getByText("Scheduled for 17 Dec")).toHaveCount(0);
  await expect(dialog).toContainText("17 December 2026");
});

test("UX-05 onboarding offers working templates and goes away after the first bill", async ({ page }) => {
  await installMockAccountApi(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/app/");
  const first = page.getByRole("button", { name: "Add your first bill" });
  await expect(first).toBeInViewport();
  await expect(first).toHaveCSS("color", "rgb(13, 20, 14)");
  await expect(page.getByRole("region", { name: "12-month forecast" })).toHaveCount(0);
  for (const [choice, value] of [["Electricity", "Electricity (MEA)"], ["Custom", ""], ["Netflix", "Netflix"]]) {
    await page.getByRole("button", { name: choice, exact: true }).click();
    await expect(page.getByLabel("Bill name")).toHaveValue(value);
    if (choice !== "Netflix") {
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("button", { name: choice, exact: true })).toBeFocused();
    }
  }
  // C-06: a template never carries a price as fact, so the amount is the user's to enter.
  await expect(page.getByLabel("Amount per bill")).toHaveValue("");
  await page.getByLabel("Amount per bill").fill("349");
  await page.getByText("Save bill", { exact: true }).click();
  await expect(first).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Monthly average" })).toContainText("฿349.00");
});

test("UX-19 successful retry and long-list edit focus one visible confirmation", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-17T10:00:00"));
  await installMockAccountApi(page, { failFirstPost: true });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/app/");
  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("Netflix");
  await page.getByLabel("Amount per bill").fill("349");
  await page.getByLabel("Next billing date").fill("2026-12-19");
  const save = page.getByRole("button", { name: "Save bill" });
  await save.click();
  await expect(page.getByLabel("Bill name")).toHaveValue("Netflix");
  await expect(page.getByRole("alert").filter({ hasText: "Couldn’t save" })).toBeVisible();
  await save.click();
  const message = page.getByText("Netflix added · Due 19 Dec", { exact: true });
  await expect(message).toBeFocused();
  await expect(message).toBeInViewport({ ratio: 1 });
  const view = page.getByRole("button", { name: "View bill", exact: true });
  await expect(view).toHaveCSS("color", "rgb(255, 255, 255)");
  await view.click();
  await expect(page.getByRole("dialog")).toContainText("19 December 2026");
  await page.keyboard.press("Escape");
  await page.unrouteAll();
  await installMockAccountApi(page, { mixed: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/bills/");
  await page.getByLabel("Edit Car insurance").click();
  await page.getByLabel("Amount per bill").fill("19000");
  await save.click();
  const edit = page.getByText("Car insurance updated · Due 29 Dec");
  await expect(edit).toBeFocused();
  await expect(edit).toBeInViewport({ ratio: 1 });
});

test("UX-20 undated yearly bill contributes to the average and can be scheduled", async ({ page }) => {
  await installMockAccountApi(page);
  await page.clock.setFixedTime(new Date("2026-12-17T10:00:00"));
  await page.goto("/app/");
  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("Cloud storage");
  await page.getByLabel("Billing cycle").selectOption("annual");
  await page.getByLabel("Amount per bill").fill("1200");
  await expect(page.getByText(/counts toward your monthly average/i)).toBeVisible();
  const save = page.getByRole("button", { name: "Save bill" });
  await save.click();
  await expect(page.getByText(/Saved · ฿100.00\/mo/)).toBeInViewport();
  const setDate = page.getByRole("button", { name: "Set reminder date" });
  await expect(setDate).toHaveCSS("color", "rgb(255, 255, 255)");
  await setDate.click();
  await page.getByLabel("Next billing date").fill("2026-12-18");
  await save.click();
  await expect(page.getByLabel("View Cloud storage on 18 December 2026")).toHaveCount(1);
  await expect(page.getByLabel("View Cloud storage on 18 December 2026")).toContainText("฿1,200.00");
});

test("UX-27 selecting a calendar date reveals rows and separate totals above the dock", async ({ page }) => {
  await openMixed(page, "/app/calendar/");
  for (const [width, height] of [[390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height });
    const day = (n: number) => page.locator(`time[datetime="2026-12-${n}"]`).first();
    await day(18).click();
    const details = page.getByRole("complementary", { name: "18 December 2026" });
    await expect(details).toContainText("฿1,339.00");
    const rows = details.locator(".pulse-bill-card");
    await expect(rows).toHaveCount(2);
    // The selected day is rendered before the next-frame focus and scroll.
    await expect(details.getByRole("heading")).toBeFocused();
    const dock = (await page.locator(".pulse-mobile-nav").boundingBox())!;
    const last = (await rows.last().boundingBox())!;
    expect(last.y + last.height).toBeLessThan(dock.y);
    await expect(details.getByRole("heading")).toBeInViewport({ ratio: 1 });
    await day(17).click();
    const selected = page.getByRole("complementary", { name: "17 December 2026" });
    await expect(selected).toContainText("฿349.00 THB");
    await expect(selected).toContainText("$10.00 USD");
    await day(25).click();
    await expect(page.locator("aside .pulse-bill-card")).toHaveCount(0);
    const tile = page.getByRole("button", { name: /^18 December 2026/ });
    await tile.locator(".pulse-logo").first().click();
    await expect(details).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await day(25).click();
    await tile.click({ position: { x: 7, y: 9 } });
    await expect(details).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

test("UX-28 one target per day, keyboard month boundaries and detail focus return", async ({ page }) => {
  await openMixed(page, "/app/calendar/");
  const grid = page.locator(".pulse-cal-grid");
  const day = (name: string) => grid.getByRole("button", { name: new RegExp("^" + name) });
  const friday = day("18 December 2026");
  await expect(friday).toHaveCount(1);
  await expect(grid.locator("button button")).toHaveCount(0);
  await friday.locator(".pulse-logo").first().click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(friday).toHaveAttribute("aria-pressed", "true");
  await day("31 December 2026").press("ArrowRight");
  await expect(day("1 January 2027")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(day("31 December 2026")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  // Phones move focus to the day heading one frame later; a key sent sooner lands there instead.
  if (page.viewportSize()!.width < 960) await expect(page.locator("aside h2")).toBeFocused();
  const row = page.locator("aside .pulse-bill-card").filter({ hasText: "Netflix" });
  await row.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
});

test("UX-12 a final payment has no invented next date", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-17T10:00:00"));
  await installMockAccountApi(page);
  await page.goto("/app/");
  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("Final fee");
  await page.getByLabel("Billing cycle").selectOption("one_time");
  await page.getByLabel("Amount per bill").fill("350");
  await page.getByLabel("Next billing date").fill("2026-12-17");
  await page.getByRole("button", { name: "Save bill" }).click();
  await page.getByLabel("View Final fee on 17 December 2026").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Mark as paid" }).click();
  await expect(dialog).toContainText("No further payment scheduled");
  await expect(dialog).not.toContainText("Next due");
  await expect(dialog.getByText("Scheduled for 17 Dec")).toHaveCount(1);
  await dialog.getByText("Undo payment").click();
  await expect(dialog.getByText("Due date", { exact: true })).toBeVisible();
});

test("UX-19 Calendar returns focus to Add bill when the shared form closes after save", async ({ page }) => {
  await installMockAccountApi(page);
  await page.goto("/app/calendar/");
  const add = page.getByRole("button", { name: "Add bill" });
  await openManualAddBill(page);
  await page.getByLabel("Bill name").fill("Calendar bill");
  await page.getByLabel("Amount per bill").fill("199");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Calendar bill added." })).toBeVisible();
  await expect(add).toBeFocused();
});
