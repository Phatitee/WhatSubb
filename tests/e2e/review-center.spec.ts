import { expect, test, type Page } from "@playwright/test";

// Synthetic data only.
const ACCOUNT = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ploy@example.test",
  name: "Ploy",
  emailVerified: true,
  timezone: "Asia/Bangkok",
  remindersEnabled: true,
};

function card(id: string, name: string, amount: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    kind: "new",
    state: "pending",
    serviceName: name,
    initials: name.slice(0, 2).toUpperCase(),
    billingAccount: "p***@example.test",
    sources: { ocr: 0, gmail: 3 },
    evidenceCount: 3,
    periodCount: 3,
    amountInMinorUnits: amount,
    previousAmountInMinorUnits: null,
    currency: "THB",
    cycle: "monthly",
    cycleInterval: null,
    cycleSource: "inferred",
    latestPaidOn: "2026-12-05",
    renewalDate: "2027-01-05",
    renewalDateSource: "estimated",
    trialEndDate: null,
    missingFields: [],
    bulkBlockers: ["inferred_cycle"],
    match: null,
    decision: null,
    dismissReason: null,
    targetSubscriptionId: null,
    decidedAt: null,
    version: 1,
    createdAt: "2026-12-17T06:05:00.000Z",
    updatedAt: "2026-12-17T06:05:00.000Z",
    evidence: [
      { id: `${id}-e1`, sourceKind: "gmail", label: "Email in p***@example.test", documentId: null, emailMessageId: "msg-1", occurredOn: "2026-12-05", amountInMinorUnits: amount, currency: "THB", invoiceRef: "SBX-3", status: "active", countedAsPaymentOf: null, fieldsMeta: null },
    ],
    ...extra,
  };
}

async function installReviewApi(page: Page, options: { pending?: number; ready?: boolean } = {}) {
  const ready = options.ready ? { cycleSource: "extracted", bulkBlockers: [] } : {};
  const pending = [
    card("40000000-0000-4000-8000-000000000001", "StreamBox", 14900, ready),
    card("40000000-0000-4000-8000-000000000002", "MusicHub", 12900, ready),
    card("40000000-0000-4000-8000-000000000003", "NewsDaily", 5900, { missingFields: ["renewalDate"], renewalDate: null, bulkBlockers: ["missing_fields"] }),
    ...Array.from({ length: Math.max(0, (options.pending ?? 3) - 3) }, (_, index) =>
      card("40000000-0000-4000-8000-" + String(index + 4).padStart(12, "0"), "Service " + index, 9900, index ? ready : {}),
    ),
  ].slice(0, options.pending ?? 3);
  const bulkRequests: { id: string; version: number }[][] = [];
  const bills: Record<string, unknown>[] = [];
  const notifications = [
    { id: "60000000-0000-4000-8000-000000000001", kind: "sync_summary", title: "3 subscriptions found in Gmail need your review", body: "Nothing is tracked until you confirm it in Pending Review.", subscriptionId: null, candidateId: null, createdAt: "2026-12-17T06:00:00.000Z", readAt: null as string | null },
    { id: "60000000-0000-4000-8000-000000000002", kind: "upcoming_charge", title: "Gym Plus renews on 2026-12-20", body: "990.00 THB is due.", subscriptionId: null, candidateId: null, createdAt: "2026-12-17T05:00:00.000Z", readAt: null as string | null },
  ];
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/api/v1/")) writes.push(new URL(request.url()).pathname);
  });

  await page.route("**/api/v1/me", (route) => route.fulfill({ json: ACCOUNT }));
  await page.route("**/api/v1/subscriptions", (route) => route.fulfill({ json: bills }));
  await page.route("**/api/v1/documents*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/receipt-ocr/consent", (route) => route.fulfill({ json: { ocrConsentAccepted: true } }));
  await page.route("**/api/v1/review/summary", (route) =>
    route.fulfill({
      json: {
        pendingCount: pending.filter((c) => c.state === "pending").length,
        unreadNotifications: notifications.filter((n) => !n.readAt).length,
        unconfirmedMonthlyEstimates: [{ currency: "THB", amountInMinorUnits: pending.filter((c) => c.state === "pending").reduce((s, c) => s + (c.amountInMinorUnits as number), 0) }],
        processing: { ocrRunning: 0, ocrFailed: 0, emailSyncRunning: 0, emailSyncFailed: 0 },
      },
    }),
  );
  await page.route("**/api/v1/review/candidates?state=pending", (route) =>
    route.fulfill({ json: pending.filter((c) => c.state === "pending") }),
  );
  await page.route("**/api/v1/review/candidates/bulk-confirm", async (route) => {
    const { items } = route.request().postDataJSON() as { items: { id: string; version: number }[] };
    bulkRequests.push(items);
    const results = items.map((item, index) => {
      const target = pending.find((c) => c.id === item.id)!;
      if (index > 0) return { id: item.id, outcome: "skipped", reason: "possible_duplicate" };
      target.state = "approved";
      return { id: item.id, outcome: "approved", subscriptionId: "10000000-0000-4000-8000-000000000009", name: target.serviceName };
    });
    await route.fulfill({ json: { results } });
  });
  await page.route("**/api/v1/review/candidates/*/confirm", async (route) => {
    const id = route.request().url().split("/candidates/")[1].split("/")[0];
    const target = pending.find((c) => c.id === id)!;
    const body = route.request().postDataJSON() as { fields: { name: string; amountInMinorUnits: number; renewalDate: string } };
    target.state = "approved";
    bills.push({
      id: "10000000-0000-4000-8000-000000000001", name: body.fields.name, amountInMinorUnits: body.fields.amountInMinorUnits,
      currency: "THB", cycle: "monthly", category: "subscription", logo: null, remindersEnabled: true, reminderOffsets: [3],
      nextBillingDate: body.fields.renewalDate, nextBillingDateSource: "estimated", trialEndDate: null, cycleInterval: null,
      installmentsTotal: null, installmentsPaid: null, variableRecentAmounts: null, customDates: null, status: "active",
      billingAccount: "p***@example.test", version: 1,
    });
    await route.fulfill({ json: { candidate: target, alreadyResolved: false, subscriptionId: "10000000-0000-4000-8000-000000000001" } });
  });
  await page.route("**/api/v1/review/candidates/*/dismiss", async (route) => {
    const id = route.request().url().split("/candidates/")[1].split("/")[0];
    const target = pending.find((c) => c.id === id)!;
    target.state = "dismissed";
    await route.fulfill({ json: { candidate: target, alreadyResolved: false, subscriptionId: null } });
  });
  await page.route(/\/api\/v1\/review\/candidates\/[0-9a-f-]+$/, (route) => {
    const id = route.request().url().split("/candidates/")[1];
    return route.fulfill({ json: pending.find((c) => c.id === id) });
  });
  await page.route("**/api/v1/notifications", (route) => route.fulfill({ json: notifications }));
  await page.route("**/api/v1/notifications/read-all", (route) => {
    const marked = notifications.filter((n) => !n.readAt).length;
    for (const n of notifications) n.readAt = n.readAt ?? "2026-12-17T07:00:00.000Z";
    return route.fulfill({ json: { marked } });
  });
  return { pending, bills, notifications, writes, bulkRequests };
}

test.describe("Notification Center and Pending Review", () => {
  test("shows the pending count on the bell and a separate unread dot, and opens Pending Review first", async ({ page }) => {
    await installReviewApi(page);
    await page.goto("/app/");
    const bell = page.getByRole("button", { name: /^Notifications/ });
    await expect(bell).toHaveAccessibleName("Notifications: 3 subscriptions to review, 2 unread notifications");
    await expect(page.getByTestId("pending-badge")).toHaveText("3");
    await expect(page.getByTestId("unread-dot")).toBeVisible();

    // The bell sits in the top-right corner of the header.
    const header = (await page.locator(".pulse-header").boundingBox())!;
    const bellBox = (await bell.boundingBox())!;
    expect(bellBox.x + bellBox.width).toBeGreaterThan(header.x + header.width * 0.6);
    expect(bellBox.y).toBeLessThan(header.y + header.height);

    await bell.click();
    const center = page.getByRole("dialog", { name: "Notification Center" });
    await expect(center.getByRole("tab", { name: "Pending Review (3)" })).toHaveAttribute("aria-selected", "true");
    await expect(center.getByRole("list", { name: "Subscriptions to review" }).getByRole("listitem")).toHaveCount(3);
    // Opening the bell leaves the count unchanged.
    await expect(page.getByTestId("pending-badge")).toHaveText("3");
  });

  test("marking all notifications as read keeps three pending items on the badge and the banner", async ({ page }) => {
    await installReviewApi(page);
    await page.goto("/app/");
    const banner = page.getByRole("region", { name: "3 subscriptions need your review" });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Unconfirmed estimate");

    await page.getByRole("button", { name: /^Notifications/ }).click();
    const center = page.getByRole("dialog", { name: "Notification Center" });
    const notificationsTab = center.getByRole("tab", { name: "Notifications" });
    // Keyboard: arrow keys move between tabs.
    await center.getByRole("tab", { name: "Pending Review (3)" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(notificationsTab).toBeFocused();
    await expect(notificationsTab).toHaveAttribute("aria-selected", "true");
    await center.getByRole("button", { name: "Mark all as read" }).click();
    await expect(center.getByText("Marked 2 notifications as read.")).toBeVisible();
    await expect(page.getByTestId("unread-dot")).toHaveCount(0);
    await expect(page.getByTestId("pending-badge")).toHaveText("3");
    await page.keyboard.press("Escape");
    await expect(banner).toBeVisible();
  });

  test("confirms one card from the banner's Review now and refreshes the queue, badge and banner together", async ({ page }) => {
    const api = await installReviewApi(page);
    await page.goto("/app/");
    await page.getByRole("button", { name: "Review now" }).click();
    const center = page.getByRole("dialog", { name: "Notification Center" });
    await center.getByRole("button", { name: /StreamBox/ }).click();
    await expect(center.getByRole("heading", { name: "StreamBox" })).toBeFocused();
    await expect(center.getByText("Estimate", { exact: true })).toBeVisible();
    await expect(center.getByText("Estimated", { exact: true })).toBeVisible();
    await expect(center.getByRole("link", { name: "Open in Gmail" })).toHaveAttribute("href", /mail\.google\.com/);
    await center.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(center.getByText(/Now tracking StreamBox/)).toBeVisible();
    await expect(center.getByRole("tab", { name: "Pending Review (2)" })).toBeVisible();
    await expect(page.getByTestId("pending-badge")).toHaveText("2");
    expect(api.writes).toEqual(["/api/v1/review/candidates/40000000-0000-4000-8000-000000000001/confirm"]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("region", { name: "2 subscriptions need your review" })).toBeVisible();
  });

  test("dismiss offers the three choices and explains the provider agreement is unchanged", async ({ page }) => {
    const api = await installReviewApi(page, { pending: 1 });
    await page.goto("/app/");
    await page.getByRole("button", { name: /^Notifications/ }).click();
    const center = page.getByRole("dialog", { name: "Notification Center" });
    await center.getByRole("button", { name: /StreamBox/ }).click();
    await center.getByRole("button", { name: "Dismiss", exact: true }).click();
    const reasons = center.getByRole("group", { name: "Why dismiss it?" });
    await expect(reasons.getByRole("radio")).toHaveCount(3);
    await expect(reasons).toContainText("agreement with the provider stays as it is");
    await reasons.getByRole("radio", { name: /Stop suggesting this service/ }).check();
    await center.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(center.getByText(/Dismissed: stop suggesting this service/)).toBeVisible();
    await expect(center.getByText("Nothing to review.")).toBeVisible();
    await expect(page.getByTestId("pending-badge")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("region", { name: /need your review|needs your review/ })).toHaveCount(0);
    expect(api.writes).toHaveLength(1);
  });

  test("Review later keeps the item pending", async ({ page }) => {
    const api = await installReviewApi(page, { pending: 1 });
    await page.goto("/app/");
    await page.getByRole("button", { name: /^Notifications/ }).click();
    const center = page.getByRole("dialog", { name: "Notification Center" });
    await center.getByRole("button", { name: /StreamBox/ }).click();
    await center.getByRole("button", { name: "Review later" }).click();
    await expect(center.getByText("Saved for later. It stays in Pending Review.")).toBeVisible();
    await expect(page.getByTestId("pending-badge")).toHaveText("1");
    expect(api.writes).toHaveLength(0);
  });

  test("confirms only the ticked complete cards after a summary, and says which stayed pending", async ({ page }) => {
    const api = await installReviewApi(page, { ready: true });
    await page.goto("/app/");
    await page.getByRole("button", { name: /^Notifications/ }).click();
    const center = page.getByRole("dialog", { name: "Notification Center" });
    // The card with missing details has no checkbox, and nothing is selected for the user.
    await expect(center.getByRole("checkbox")).toHaveCount(2);
    const confirmSelected = center.getByRole("button", { name: "Confirm selected (0)" });
    await expect(confirmSelected).toBeDisabled();
    await center.getByRole("checkbox", { name: "Select StreamBox to confirm together" }).check();
    await center.getByRole("checkbox", { name: "Select MusicHub to confirm together" }).check();
    await center.getByRole("button", { name: "Confirm selected (2)" }).click();

    await expect(center.getByRole("heading", { name: "Confirm 2 subscriptions?" })).toBeFocused();
    await expect(center.getByText("Estimate")).toHaveCount(2);
    expect(api.bulkRequests).toHaveLength(0);
    await center.getByRole("button", { name: "Confirm 2 subscriptions" }).click();

    await expect(center.getByRole("status").filter({ hasText: "Confirmed 1 subscription." })).toContainText(
      "Still in Pending Review: MusicHub (it may match a subscription you already track)",
    );
    expect(api.bulkRequests[0].map((i) => i.id)).toEqual([
      "40000000-0000-4000-8000-000000000001",
      "40000000-0000-4000-8000-000000000002",
    ]);
    await expect(page.getByTestId("pending-badge")).toHaveText("2");
  });

  test("hides the banner when nothing is pending and opens Notifications by default", async ({ page }) => {
    await installReviewApi(page, { pending: 0 });
    await page.goto("/app/");
    await expect(page.getByRole("region", { name: /need your review/ })).toHaveCount(0);
    await page.getByRole("button", { name: /^Notifications/ }).click();
    const center = page.getByRole("dialog", { name: "Notification Center" });
    await expect(center.getByRole("tab", { name: "Notifications" })).toHaveAttribute("aria-selected", "true");
    await expect(center.getByText("Gym Plus renews on 2026-12-20")).toBeVisible();
  });

  test("fits a 320px screen with room to inspect evidence and edit details", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await installReviewApi(page);
    await page.goto("/app/");
    await page.getByRole("button", { name: /^Notifications/ }).click();
    const center = page.getByRole("dialog", { name: "Notification Center" });
    await center.getByRole("button", { name: /StreamBox/ }).click();
    await center.getByRole("button", { name: "Edit & Confirm" }).click();
    await expect(center.getByLabel("Price")).toBeVisible();
    const sheet = (await center.locator(".pulse-dialog-sheet").boundingBox())!;
    expect(sheet.width).toBeGreaterThanOrEqual(318);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow).toBe(false);
  });

  test("M3: linking sends the renewal type and asks before moving a bill", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await installReviewApi(page, { pending: 1 });
    const civic = { id: "30000000-0000-4000-8000-000000000001", name: "Civic", registration: null, makeModel: null, archivedAt: null, version: 1 };
    const target = "10000000-0000-4000-8000-000000000007";
    const links: Record<string, unknown>[] = [];
    await page.route("**/api/v1/vehicles*", (route) => route.fulfill({ json: [civic] }));
    await page.route("**/api/v1/review/candidates/*/confirm", (route) =>
      route.fulfill({
        status: 409,
        json: { error: "possible_duplicate", matches: [{ subscriptionId: target, name: "StreamBox", status: "active", amountInMinorUnits: 14900, currency: "THB", cycle: "monthly", billingAccount: null }] },
      }),
    );
    await page.route("**/api/v1/review/candidates/*/link", async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      links.push(body);
      if (body.vehicleId && !body.moveBill) return route.fulfill({ status: 409, json: { error: "bill_would_move", currentPlace: "Home" } });
      return route.fulfill({ json: { candidate: card("40000000-0000-4000-8000-000000000001", "StreamBox", 14900, { state: "linked" }), alreadyResolved: false, subscriptionId: target } });
    });
    await page.goto("/app/");
    await page.getByRole("button", { name: "Review now" }).click();
    const center = page.getByRole("dialog", { name: "Notification Center" });
    await center.getByRole("button", { name: /StreamBox/ }).click();
    await center.getByRole("combobox", { name: "Related to" }).selectOption("vehicle");
    await center.getByLabel("Vehicle", { exact: true }).selectOption(civic.id);
    await center.getByLabel("Renewal type").selectOption("annual_tax");
    await center.getByRole("button", { name: "Confirm", exact: true }).click();
    await center.getByRole("button", { name: "Link to this" }).click();

    const move = center.getByRole("alert", { name: "Move this bill?" });
    await expect(move).toContainText("StreamBox is in Home");
    expect(links).toEqual([{ subscriptionId: target, vehicleId: civic.id, vehicleRenewalType: "annual_tax" }]);
    await expect(move.getByRole("button", { name: "Keep in Home and link" })).toBeVisible();
    expect(await center.evaluate((el) => [...el.querySelectorAll("*")].some((n) => n.getBoundingClientRect().right > el.getBoundingClientRect().right + 1))).toBe(false);
    await move.getByRole("button", { name: "Move to Civic and link" }).click();
    await expect(center.getByText("Linked the evidence to StreamBox.", { exact: false })).toBeVisible();
    expect(links[1]).toEqual({ subscriptionId: target, vehicleId: civic.id, vehicleRenewalType: "annual_tax", moveBill: true });
  });
});

test("TRK-08 select ready skips both blocked cards and still requires a summary", async ({ page }) => {
  const api = await installReviewApi(page, { pending: 10, ready: true });
  await page.goto("/app/?action=review");
  const center = page.getByRole("dialog", { name: "Notification Center" });
  const select = center.getByRole("button", { name: "Select ready (8)" });
  await select.click();
  await expect(center.getByRole("checkbox", { checked: true })).toHaveCount(8);
  await center.getByRole("button", { name: "Clear selection" }).click();
  await expect(center.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await select.click();
  await center.getByRole("button", { name: "Confirm selected (8)" }).click();
  await expect(center.getByRole("heading", { name: "Confirm 8 subscriptions?" })).toBeFocused();
  expect(api.bulkRequests).toHaveLength(0);
  await center.getByRole("button", { name: "Confirm 8 subscriptions" }).click();
  await expect(center.getByRole("status").filter({ hasText: "Confirmed 1 subscription." })).toBeVisible();
  await expect(center.locator(".pulse-center-status")).toBeFocused();
  expect(api.bulkRequests[0].map(item => item.id)).toEqual(api.pending.filter(item => !item.bulkBlockers.length).map(item => item.id));
});

test("TRK-08 select ready respects the 50 card limit without locking checked cards", async ({ page }) => {
  await installReviewApi(page, { pending: 54, ready: true });
  await page.goto("/app/?action=review");
  await page.getByRole("button", { name: "Select first 50 ready" }).click();
  const boxes = page.getByRole("checkbox");
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(50);
  await expect(boxes.last()).toBeDisabled();
  await boxes.first().uncheck();
  await expect(boxes.last()).toBeEnabled();
});
