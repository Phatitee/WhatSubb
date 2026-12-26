import { expect, test, type Page } from "@playwright/test";
import { bill, mockApp, paymentMethod } from "./app-fixtures";
import { openManualAddBill, settled } from "./add-bill";

/** C-07 payment methods and C-26 amounts by method. Synthetic data only. */

const TODAY = "2027-01-10T05:00:00Z";
const card = paymentMethod(1, "Everyday card", { issuer: "Sample Bank", last4: "4242" });
const cash = paymentMethod(2, "Cash", { kind: "cash", color: "sand" });
const manual = (page: Page) => page.getByRole("dialog", { name: "Add manually" });
const wallet = (page: Page) => page.getByRole("group", { name: "Pay with (optional)" });
const copies = () => [structuredClone(card), structuredClone(cash)];

function bodies(page: Page, method: string, path: RegExp) {
  const seen: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.method() === method && path.test(new URL(request.url()).pathname)) seen.push(request.postDataJSON());
  });
  return seen;
}

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date(TODAY) });
});

test("plan 15: a bill is saved with the chosen card; the detail shows it, and a second save sends only changes", async ({ page }) => {
  await mockApp(page, { paymentMethods: copies() });
  const posted = bodies(page, "POST", /\/subscriptions$/);
  const patched = bodies(page, "PATCH", /\/subscriptions\//);
  await page.goto("/app/bills/");
  await openManualAddBill(page);
  const form = manual(page);
  await form.getByLabel("Bill name").fill("Music");
  await form.getByLabel(/^Amount per bill/).fill("139");
  await expect(wallet(page).getByRole("radio", { name: "None" })).toBeChecked();
  await wallet(page).getByRole("radio", { name: /Everyday card/ }).check();
  await expect(wallet(page).locator(".pulse-wallet-lip")).toHaveText("Everyday card ••4242");
  await form.getByRole("button", { name: "Save bill" }).click();
  await expect(form).toHaveCount(0);
  expect(posted[0]).toMatchObject({ name: "Music", paymentMethodId: card.id });

  const row = page.getByRole("region", { name: "All bills" }).locator("article");
  await row.getByRole("button", { name: /Music/ }).first().click();
  await expect(page.locator(".pulse-info-cell-wide")).toContainText("Everyday card ••4242");
  await page.keyboard.press("Escape");

  await row.getByRole("button", { name: /^Edit/ }).click();
  await expect(wallet(page).getByRole("radio", { name: /Everyday card/ })).toBeChecked();
  await page.getByLabel(/^Amount per bill/).fill("149");
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect.poll(() => patched.length).toBe(1);
  expect(patched[0]).not.toHaveProperty("paymentMethodId");
  await row.getByRole("button", { name: /^Edit/ }).click();
  await wallet(page).getByRole("radio", { name: "None" }).check();
  await page.getByRole("button", { name: "Save bill" }).click();
  await expect.poll(() => patched.length).toBe(2);
  expect(patched[1]).toMatchObject({ paymentMethodId: null });
});

test("plan 4, 5: a new method is added inside the form, and a full card number never leaves the field", async ({ page }) => {
  await mockApp(page, { paymentMethods: [] });
  const created = bodies(page, "POST", /\/payment-methods$/);
  const posted = bodies(page, "POST", /\/subscriptions$/);
  await page.goto("/app/bills/");
  await openManualAddBill(page);
  await manual(page).getByLabel("Bill name").fill("Gym");
  await manual(page).getByLabel(/^Amount per bill/).fill("990");
  await wallet(page).getByRole("button", { name: "Add a payment method" }).click();
  const editor = page.getByRole("dialog", { name: "Add a payment method" });
  const digits = editor.getByLabel("Last 4 digits (optional)");
  await digits.fill("4111 1111 1111 1111");
  await expect(digits).toHaveValue("");
  await expect(editor.getByRole("alert")).toContainText("only the last 4 digits");
  const name = editor.getByLabel("Name (optional)");
  for (const secret of ["4111111111111111", "๔๑๑๑๑", "Visa 12/28", "CVV 123"]) {
    await name.fill(secret);
    await expect(name).toHaveValue("");
    await expect(editor.getByRole("alert")).toBeVisible();
  }
  await digits.fill("42");
  await editor.getByRole("button", { name: "Save method" }).click();
  await expect(editor.getByRole("alert")).toHaveText("Enter exactly 4 digits, or leave this empty.");
  expect(created).toHaveLength(0);
  await digits.fill("4242");
  await editor.getByLabel("Bank or provider (optional)").fill("Sample Bank");
  await editor.getByRole("radio", { name: "Violet" }).check();
  await editor.getByRole("button", { name: "Save method" }).click();
  await expect(editor).toHaveCount(0);
  expect(created).toEqual([{ kind: "card", label: "Sample Bank", issuer: "Sample Bank", last4: "4242", color: "violet" }]);
  // The bill form around it is untouched, and the new card is the chosen one.
  await expect(manual(page).getByLabel("Bill name")).toHaveValue("Gym");
  await expect(wallet(page).getByRole("radio", { name: /Sample Bank/ })).toBeChecked();
  await expect(wallet(page).getByRole("radio", { name: /Sample Bank/ })).toBeFocused();
  expect(posted).toHaveLength(0);
  await manual(page).getByRole("button", { name: "Save bill" }).click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]).toHaveProperty("paymentMethodId");
});

test("Escape in the method dialog closes only that dialog", async ({ page }) => {
  await mockApp(page, { paymentMethods: copies() });
  await page.goto("/app/bills/");
  await openManualAddBill(page);
  await manual(page).getByLabel("Bill name").fill("Gym");
  await wallet(page).getByRole("button", { name: "Add a payment method" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Add a payment method" })).toHaveCount(0);
  await expect(manual(page).getByLabel("Bill name")).toHaveValue("Gym");
  await expect(wallet(page).getByRole("button", { name: "Add a payment method" })).toBeFocused();
});

test("plan 12: with an API released before this feature, bills still save and nothing about methods shows", async ({ page }) => {
  await mockApp(page, { bills: [bill(1, "Music", 13900, "2027-01-17")] });
  const posted = bodies(page, "POST", /\/subscriptions$/);
  await page.goto("/app/bills/");
  await expect(page.getByRole("group", { name: "Filter bills by payment method" })).toHaveCount(0);
  await openManualAddBill(page);
  await expect(wallet(page)).toHaveCount(0);
  await manual(page).getByLabel("Bill name").fill("Rent");
  await manual(page).getByLabel(/^Amount per bill/).fill("9000");
  await manual(page).getByRole("button", { name: "Save bill" }).click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]).not.toHaveProperty("paymentMethodId");
  await page.goto("/app/");
  await expect(page.getByRole("heading", { name: "12-month forecast" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "By payment method" })).toHaveCount(0);
});

test("Bills can be filtered by method and by no method", async ({ page }) => {
  await mockApp(page, {
    paymentMethods: copies(),
    bills: [
      { ...bill(1, "Music", 13900, "2027-01-17"), paymentMethodId: card.id },
      { ...bill(2, "Rent", 900000, "2027-01-20"), paymentMethodId: cash.id },
      bill(3, "Water", 20000, "2027-01-22"),
    ],
  });
  await page.goto("/app/bills/");
  const filter = page.getByRole("group", { name: "Filter bills by payment method" });
  const rows = page.getByRole("region", { name: "All bills" }).locator("article");
  await expect(rows).toHaveCount(3);
  await filter.getByRole("button", { name: /Everyday card/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Music");
  await filter.getByRole("button", { name: /No method set/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Water");
  await filter.getByRole("button", { name: "Any method" }).click();
  await page.getByLabel("Search bills").fill("4242");
  await expect(rows).toHaveCount(1);
});

test("plan 6, 7, 8: the breakdown adds up to the numbers above it, one currency at a time", async ({ page }) => {
  await mockApp(page, {
    paymentMethods: copies(),
    bills: [
      { ...bill(1, "Music", 34900, "2027-01-15"), paymentMethodId: card.id },
      { ...bill(2, "Cleaner", 10000, "2027-01-20"), paymentMethodId: cash.id },
      bill(3, "Water", 5000, "2027-01-22"),
      { ...bill(4, "Cloud", 2000, "2027-01-25"), currency: "USD", paymentMethodId: card.id },
    ],
  });
  await page.goto("/app/");
  const section = page.getByRole("region", { name: "By payment method" });
  await expect(section.getByRole("listitem")).toHaveText([/Everyday card.*349\.00/, /Cash.*100\.00/, /No method set.*50\.00/]);
  await expect(section.locator(".pulse-methods-total")).toContainText("499.00");
  await expect(page.locator(".pulse-cash dd").first()).toContainText("499.00");
  const height = (await section.locator(".pulse-methods-viz").boundingBox())!.height;
  await section.getByRole("button", { name: "12 months" }).click();
  await expect(section.locator(".pulse-methods-total")).toContainText("5,988.00");
  expect((await section.locator(".pulse-methods-viz").boundingBox())!.height).toBe(height);
  await page.getByRole("group", { name: "Summary currency" }).getByRole("button", { name: "USD" }).click();
  await expect(section.getByRole("listitem")).toHaveText([/Everyday card.*240\.00/]);
});

test("plan 10: Account edits a method, and deleting one says how many bills keep going without it", async ({ page }) => {
  await mockApp(page, {
    paymentMethods: copies(),
    bills: [{ ...bill(1, "Music", 13900, "2027-01-17"), paymentMethodId: card.id }],
  });
  await page.goto("/app/account/");
  const section = page.getByRole("region", { name: "Payment methods" });
  await expect(section.getByRole("listitem").first()).toContainText("1 bill");
  await section.getByRole("button", { name: "Edit Everyday card ••4242" }).click();
  const editor = page.getByRole("dialog", { name: "Edit payment method" });
  await editor.getByLabel("Name (optional)").fill("Travel card");
  await editor.getByRole("button", { name: "Save method" }).click();
  await expect(section.getByRole("status")).toHaveText("Travel card ••4242 saved.");
  await section.getByRole("button", { name: "Delete Travel card ••4242" }).click();
  await expect(section).toContainText("1 bill stays in WhatSubb with no method set.");
  await section.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(section.getByRole("status")).toHaveText("Travel card ••4242 deleted.");
  await expect(section.getByRole("listitem")).toHaveCount(1);
  await page.goto("/app/bills/");
  await expect(page.getByRole("region", { name: "All bills" }).locator("article")).toHaveCount(1);
});

for (const width of [320, 375, 768, 1440]) {
  test(`${width}px: wallet, editor, account and breakdown fit without moving sideways`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 700 ? 667 : 900 });
    const many = [...copies(), ...["ocean", "violet", "coral", "slate"].map((color, i) =>
      paymentMethod(i + 3, `บัตรเครดิตชื่อยาวมากสำหรับทดสอบ ${i}`, { color, issuer: "ธนาคารตัวอย่างสำหรับทดสอบ", last4: `000${i}` }))];
    await mockApp(page, { paymentMethods: many, bills: many.map((m, i) => ({ ...bill(i + 1, `Bill ${i}`, 10000 * (i + 1), "2027-01-20"), paymentMethodId: m.id })) });
    const pageOverflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await page.goto("/app/");
    await expect(page.getByRole("region", { name: "By payment method" })).toBeVisible();
    expect(await pageOverflow()).toBeLessThanOrEqual(0);
    await page.goto("/app/account/");
    await expect(page.getByRole("region", { name: "Payment methods" }).getByRole("listitem")).toHaveCount(6);
    expect(await pageOverflow()).toBeLessThanOrEqual(0);
    await page.goto("/app/bills/");
    await openManualAddBill(page);
    // The arrow keys move through the cards and the chosen one is brought into view.
    await wallet(page).getByRole("radio", { name: "None" }).focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
    const last = wallet(page).getByRole("radio").last();
    await expect(last).toBeChecked();
    await expect(last).toBeInViewport({ ratio: 0.9 });
    expect(await page.locator(".pulse-flow-body").evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollLeft])).toEqual([0, 0]);
    await wallet(page).getByRole("button", { name: "Add a payment method" }).click();
    const editor = page.getByRole("dialog", { name: "Add a payment method" });
    await settled(editor);
    expect(await editor.locator(".pulse-dialog-sheet").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });
}

test("Thai: the wallet, the editor and the breakdown read in Thai", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("whatsubb.locale", "th"));
  await mockApp(page, { paymentMethods: copies(), bills: [{ ...bill(1, "Music", 13900, "2027-01-17"), paymentMethodId: card.id }, bill(2, "Water", 5000, "2027-01-20")] });
  await page.goto("/app/");
  const section = page.getByRole("region", { name: "แยกตามวิธีชำระเงิน" });
  await expect(section).toContainText("ยังไม่ระบุวิธีชำระ");
  await expect(section.getByRole("button", { name: "12 เดือน" })).toBeVisible();
  await page.goto("/app/account/");
  await page.getByRole("region", { name: "วิธีชำระเงิน" }).getByRole("button", { name: "เพิ่มวิธีชำระเงิน" }).click();
  await expect(page.getByRole("dialog", { name: "เพิ่มวิธีชำระเงิน" }).getByLabel("เลข 4 ตัวท้าย (ไม่บังคับ)")).toBeVisible();
});
