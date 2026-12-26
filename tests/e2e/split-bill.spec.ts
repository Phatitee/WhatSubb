import { expect, test, type Page } from "@playwright/test";
import { bill, mockApp } from "./app-fixtures";
import { collection, mockSplit, scanFile, scanPng, type SplitMockOptions } from "./split-fixtures";

// Splitting a bill with friends. People, services and PromptPay numbers are synthetic.
test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Runs once at explicit widths");
  await page.clock.setFixedTime(new Date("2027-01-12T10:00:00"));
});

const STREAMBOX = bill(1, "StreamBox", 41900, "2027-01-15");
const PAYLOAD = /^00020101021229370016A000000677010111011300668912345675802TH53037645406104\.756304[0-9A-F]{4}$/;
const THREE = { mode: "equal" as const, leadDays: 3, ownerAmountInMinorUnits: null, members: ["Nok", "Ploy", "Ton"].map((name, i) => ({ id: `m${i}`, name, amountInMinorUnits: null })) };
const PROFILE = { available: true, id: "0891234567", profile: { kind: "phone" as const, masked: "•••-•••-4567", displayName: "Mint" } };

const card = (page: Page) => page.getByRole("region", { name: "Split with friends" });
const figure = (page: Page, label: string) => card(page).locator(".pulse-split-figures div", { hasText: label }).locator("dd");
const detail = (page: Page) => page.locator('dialog[aria-labelledby="bill-detail-name"]');

async function openBill(page: Page, width: number, options: SplitMockOptions = {}, target = STREAMBOX) {
  await page.setViewportSize({ width, height: width < 600 ? 812 : 900 });
  const app = await mockApp(page, { bills: [{ ...target }] });
  const split = await mockSplit(page, target as never, options);
  await page.goto("/app/bills/");
  await page.getByRole("button", { name: new RegExp(target.name) }).first().click();
  await expect(detail(page)).toBeVisible();
  return { app, split };
}

/** Replaces the device share sheet and remembers what it was given. */
async function fakeShareSheet(page: Page) {
  await page.addInitScript(() => {
    const shared: { name: string; type: string; text: string; bytes: number[] }[] = [];
    Object.assign(window, { shared });
    Object.defineProperty(navigator, "canShare", { configurable: true, value: (data: ShareData) => Boolean(data.files?.length) });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: ShareData) => {
        // A real browser refuses to share without a fresh tap.
        if (!navigator.userActivation.isActive) throw new DOMException("No tap", "NotAllowedError");
        const [file] = data.files!;
        shared.push({ name: file.name, type: file.type, text: data.text ?? "", bytes: [...new Uint8Array(await file.arrayBuffer())] });
      },
    });
  });
}
const sharedItems = (page: Page) =>
  page.evaluate(() => (window as unknown as { shared: { name: string; type: string; text: string; bytes: number[] }[] }).shared);

async function expectNoSideways(page: Page) {
  const wide = await page.evaluate(() => {
    const sheets = [...document.querySelectorAll<HTMLElement>("dialog[open] .pulse-dialog-sheet")];
    return {
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      sheets: sheets.map((sheet) => sheet.scrollWidth - sheet.clientWidth),
      outside: sheets.some((sheet) => sheet.getBoundingClientRect().right > window.innerWidth || sheet.getBoundingClientRect().left < 0),
    };
  });
  expect(wide.page).toBe(0);
  expect(wide.sheets.every((extra) => extra === 0)).toBe(true);
  expect(wide.outside).toBe(false);
  // Every amount fits its box on one line, and nothing sticks out of a box.
  const figures = await page.locator(".pulse-split-figures .pulse-info-cell").evaluateAll((cells) =>
    cells.map((cell) => {
      const amount = cell.querySelector("dd")!;
      return { over: cell.scrollWidth - cell.clientWidth, lines: Math.round(amount.getBoundingClientRect().height / parseFloat(getComputedStyle(amount).lineHeight)) };
    }),
  );
  for (const figure of figures) expect(figure).toEqual({ over: 0, lines: 1 });
}

// Chromium's toBlob encodes in idle time, so a busy page can hold it back for seconds.
test("the QR picture does not wait for the browser to be idle", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.toBlob = () => {}; // Idle time never comes.
  });
  await openBill(page, 1280, { settings: THREE, promptPay: PROFILE, collections: [collection("2027-01-15", [["Nok", "unpaid"]])] });
  await card(page).getByRole("button", { name: "Show QR for Nok" }).click();
  const image = page.getByRole("dialog", { name: "QR for Nok" }).getByRole("img");
  await expect(image).toBeVisible();
  const bytes = await image.evaluate(async (img: HTMLImageElement) => [...new Uint8Array(await (await fetch(img.src)).arrayBuffer())]);
  expect(scanPng(Buffer.from(bytes))).toBeTruthy();
});

for (const width of [375, 1280]) {
  test(`plan 1, 5, 6, 7, 20: splits, sends a QR and tracks a payment at ${width} px`, async ({ page }) => {
    await fakeShareSheet(page);
    const { split } = await openBill(page, width);
    await expect(card(page).getByText("Some services limit who can share a plan.")).toBeVisible();
    await card(page).getByRole("button", { name: "Split this bill" }).click();
    const setup = page.getByRole("dialog", { name: "Split this bill" });
    await setup.getByLabel("Friend 1 name").fill("Nok");
    for (const [i, name] of ["Ploy", "Ton"].entries()) {
      await setup.getByRole("button", { name: "Add friend" }).click();
      await expect(setup.getByLabel(`Friend ${i + 2} name`)).toBeFocused();
      await setup.getByLabel(`Friend ${i + 2} name`).fill(name);
    }
    await expect(setup.getByText("Each friend pays ฿104.75. You pay ฿104.75.")).toBeVisible();
    await expect(setup.getByLabel("Days before the charge to start collecting")).toHaveValue("3");
    await expectNoSideways(page);
    await setup.getByRole("button", { name: "Save split" }).click();
    await expect(setup).toBeHidden();
    await expect(detail(page)).toBeVisible();
    expect(split.puts).toEqual([{ mode: "equal", leadDays: 3, ownerAmountInMinorUnits: null, members: ["Nok", "Ploy", "Ton"].map((name) => ({ name, amountInMinorUnits: null })) }]);

    await expect(figure(page, "Your share")).toHaveText("฿104.75");
    const actions = card(page).locator("[data-share]", { hasText: "Nok" }).getByRole("button");
    const tops = await actions.evaluateAll((buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1);
    await expect(figure(page, "Outstanding")).toHaveText("฿314.25");
    // The bill keeps its full amount beside the owner's share.
    await expect(detail(page).locator(".pulse-detail-price")).toContainText("฿419.00");
    await expectNoSideways(page);

    // A national ID number is refused before anything is sent.
    await card(page).getByRole("button", { name: "Show QR for Nok" }).click();
    const promptPay = page.getByRole("dialog", { name: "Add PromptPay" });
    await expect(promptPay.getByText("Anyone who receives your QR can read this number inside it.")).toBeVisible();
    await promptPay.getByLabel("PromptPay phone number").fill("1234567890123");
    await promptPay.getByLabel("Name shown beside the QR").fill("Mint");
    await promptPay.getByRole("button", { name: "Save" }).click();
    await expect(promptPay.getByRole("alert")).toContainText("national ID number");
    expect(split.promptPayBodies).toEqual([]);
    await promptPay.getByLabel("PromptPay phone number").fill("089 123 4567");
    await promptPay.getByRole("button", { name: "Save" }).click();

    const qr = page.getByRole("dialog", { name: "QR for Nok" });
    await expect(qr.getByRole("img", { name: "PromptPay QR: 104.75 baht to Mint for StreamBox, เดือนมกราคม 2570" })).toBeVisible();
    await expect(qr.getByLabel("Message")).toHaveValue("ค่า StreamBox เดือนมกราคม คนละ 104.75 บาท สแกน QR นี้ได้เลย ขอบคุณนะ");
    await expectNoSideways(page);
    await qr.getByRole("button", { name: "Share", exact: true }).click();
    await expect(qr.getByRole("status")).toContainText("Mark the share as paid when you see the money");
    const [shared] = await sharedItems(page);
    expect(shared).toMatchObject({ name: "promptpay-qr-2027-01-15.png", type: "image/png", text: "ค่า StreamBox เดือนมกราคม คนละ 104.75 บาท สแกน QR นี้ได้เลย ขอบคุณนะ" });
    expect(scanPng(Buffer.from(shared.bytes))).toMatch(PAYLOAD);

    // Sharing is not paying.
    await qr.getByRole("button", { name: "Close" }).click();
    await expect(detail(page)).toBeVisible();
    await expect(card(page).locator("[data-share]", { hasText: "Nok" })).toContainText("Unpaid");
    await expect(figure(page, "Outstanding")).toHaveText("฿314.25");

    await card(page).getByRole("button", { name: "Mark Nok as paid" }).click();
    await expect(figure(page, "Collected")).toHaveText("฿104.75");
    await expect(figure(page, "Outstanding")).toHaveText("฿209.50");
    await card(page).getByRole("button", { name: "Undo paid for Nok" }).click();
    await expect(figure(page, "Collected")).toHaveText("฿0.00");
    await expect(figure(page, "Outstanding")).toHaveText("฿314.25");
    // The page shows only the masked number.
    await expect(card(page)).toContainText("•••-•••-4567 · Mint");
    expect(await page.content()).not.toContain("0891234567");
  });
}

test("plan 20: the whole flow works with the keyboard alone at 375 px", async ({ page }) => {
  await fakeShareSheet(page);
  await openBill(page, 375);
  const press = async (name: string | RegExp, role: "button" | "textbox" | "link" = "button", scope: Page | ReturnType<Page["getByRole"]> = page) => {
    const target = scope.getByRole(role, { name, exact: typeof name === "string" }).first();
    for (let i = 0; i < 60; i++) {
      if (await target.evaluate((node) => node === document.activeElement).catch(() => false)) return target;
      await page.keyboard.press("Tab");
    }
    throw new Error(`Tab never reached ${String(name)}`);
  };
  await press("Split this bill");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Friend 1 name")).toBeFocused();
  await page.keyboard.type("Nok");
  await press("Save split");
  await page.keyboard.press("Enter");
  await expect(card(page).getByRole("status")).toHaveText("Split saved.");
  await expect(detail(page)).toBeVisible();

  await press("Show QR for Nok");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("PromptPay phone number")).toBeFocused();
  // Escape closes only the dialog on top, and focus goes back to where it was opened.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Add PromptPay" })).toHaveCount(0);
  await expect(detail(page)).toBeVisible();
  await expect(card(page).getByRole("button", { name: "Show QR for Nok" })).toBeFocused();

  await page.keyboard.press("Enter");
  await page.keyboard.type("0891234567");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Mint");
  await page.keyboard.press("Enter");
  const qr = page.getByRole("dialog", { name: "QR for Nok" });
  await expect(qr.getByRole("img")).toBeVisible();
  await press("Share", "button", qr);
  await page.keyboard.press("Enter");
  await expect(qr.getByRole("status")).toBeVisible();
  expect(await sharedItems(page)).toHaveLength(1);
  await page.keyboard.press("Escape");
  await expect(detail(page)).toBeVisible();
  await press("Mark Nok as paid");
  await page.keyboard.press("Enter");
  await expect(card(page).locator("[data-share]", { hasText: "Nok" })).toContainText("Paid");
});

test("without a share sheet the owner saves the image and copies the message", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
    Object.defineProperty(navigator, "canShare", { configurable: true, value: undefined });
  });
  await openBill(page, 375, { settings: THREE, promptPay: PROFILE, collections: [collection("2027-01-15", [["Nok", "unpaid"], ["Ploy", "unpaid"], ["Ton", "paid"]])] });
  await card(page).getByRole("button", { name: "Show QR for Nok" }).click();
  const qr = page.getByRole("dialog", { name: "QR for Nok" });
  await expect(qr.getByRole("img")).toBeVisible();
  await expect(qr.getByRole("button", { name: "Share", exact: true })).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent("download"), qr.getByRole("link", { name: "Save image" }).click()]);
  expect(download.suggestedFilename()).toBe("promptpay-qr-2027-01-15.png");
  expect(await scanFile(await download.path())).toMatch(PAYLOAD);
  await qr.getByLabel("Message").fill("จ่ายค่า StreamBox ด้วยนะ");
  await qr.getByRole("button", { name: "Copy message" }).click();
  await expect(qr.getByRole("status")).toHaveText("Message copied.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("จ่ายค่า StreamBox ด้วยนะ");
});

test("closing the share sheet without sending is not an error", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
    Object.defineProperty(navigator, "share", { configurable: true, value: async () => { throw new DOMException("Cancelled", "AbortError"); } });
  });
  await openBill(page, 375, { settings: THREE, promptPay: PROFILE, collections: [collection("2027-01-15", [["Nok", "unpaid"]])] });
  await card(page).getByRole("button", { name: "Show QR for Nok" }).click();
  const qr = page.getByRole("dialog", { name: "QR for Nok" });
  await qr.getByRole("button", { name: "Share", exact: true }).click();
  await expect(qr.getByRole("alert")).toHaveCount(0);
  await expect(qr.getByRole("status")).toHaveCount(0);
});

test("plan 3: custom amounts that do not equal the bill cannot be saved", async ({ page }) => {
  const { split } = await openBill(page, 375, { suggestions: ["Ploy"] });
  await card(page).getByRole("button", { name: "Split this bill" }).click();
  const setup = page.getByRole("dialog", { name: "Split this bill" });
  await setup.getByLabel("Friend 1 name").fill("Nok");
  await setup.getByRole("button", { name: "Add Ploy" }).click();
  await expect(setup.getByLabel("Friend 2 name")).toHaveValue("Ploy");
  await setup.getByRole("radio", { name: "Custom amounts" }).check();
  await expect(setup.getByText("Adds up to ฿419.00.")).toBeVisible();
  await setup.getByLabel("Friend 1 amount in THB").fill("100");
  await expect(setup.getByText("฿39.66 left to assign.")).toBeVisible();
  await setup.getByRole("button", { name: "Save split" }).click();
  await expect(setup.getByRole("alert")).toHaveText("The amounts must add up to ฿419.00.");
  expect(split.puts).toEqual([]);
  await setup.getByLabel("Your amount in THB").fill("179.34");
  await expect(setup.getByText("Adds up to ฿419.00.")).toBeVisible();
  await expectNoSideways(page);
  await setup.getByRole("button", { name: "Save split" }).click();
  await expect(setup).toBeHidden();
  expect(split.puts[0]).toMatchObject({ mode: "custom", ownerAmountInMinorUnits: 17934, members: [{ name: "Nok", amountInMinorUnits: 10000 }, { name: "Ploy", amountInMinorUnits: 13966 }] });
});

test("plan 11, 16: an earlier unpaid share stays a separate line, and a removed friend has no name or QR", async ({ page }) => {
  await openBill(page, 375, {
    settings: THREE, promptPay: PROFILE,
    collections: [
      collection("2027-02-15", [["Nok", "unpaid"], ["Ploy", "paid"]]),
      collection("2027-01-15", [["Nok", "unpaid"], [null, "unpaid"], ["Ton", "skipped"]]),
    ],
  });
  await expect(card(page).getByRole("list", { name: "Shares this period" }).getByRole("listitem")).toHaveCount(2);
  const earlier = card(page).getByRole("list", { name: "Unpaid shares from earlier periods" });
  await expect(earlier.getByRole("listitem")).toHaveCount(2);
  await expect(earlier).toContainText("฿104.75 · from 15 Jan 2027");
  await expect(card(page).getByRole("heading", { name: "Carried from earlier periods" })).toContainText("฿209.50");
  await expect(figure(page, "Outstanding")).toHaveText("฿314.25");
  await expect(earlier.getByRole("button", { name: "Show QR for Removed friend, 15 Jan" })).toHaveCount(0);
  await earlier.getByRole("button", { name: "Skip Removed friend, 15 Jan" }).click();
  await expect(earlier.getByRole("listitem")).toHaveCount(1);
  await card(page).getByText("Past periods").click();
  await expect(card(page).getByRole("list", { name: "Settled shares for 15 Jan 2027" }).getByRole("listitem")).toHaveCount(2);
  await expectNoSideways(page);
});

test("plan 15: a bill in another currency needs the owner's baht amount before any QR", async ({ page }) => {
  const cloud = { ...bill(2, "CloudBox", 2000, "2027-01-15"), currency: "USD" };
  await openBill(page, 375, {
    settings: { ...THREE, members: THREE.members.slice(0, 2) }, promptPay: PROFILE,
    collections: [collection("2027-01-15", [["Nok", "unpaid"], ["Ploy", "unpaid"]], {
      currency: "USD", amountInMinorUnits: 2000, ownerAmountInMinorUnits: 668,
      shares: ["Nok", "Ploy"].map((name, i) => ({ id: `90000000-0000-4000-8000-00000000000${i}`, memberId: `m${i}`, name, amountInMinorUnits: 666, thbAmountInMinorUnits: null, status: "unpaid" })),
    })],
  }, cloud as typeof STREAMBOX);
  await expect(card(page).getByRole("button", { name: /Show QR/ })).toHaveCount(0);
  await expect(card(page)).toContainText("WhatSubb doesn’t convert money");
  await card(page).getByLabel("Baht amount to collect for the whole bill").fill("720");
  await card(page).getByRole("button", { name: "Save amount" }).click();
  await expect(card(page).locator("[data-share]", { hasText: "Nok" })).toContainText("฿240.00 ($6.66)");
  await card(page).getByRole("button", { name: "Show QR for Nok" }).click();
  await expect(page.getByRole("dialog", { name: "QR for Nok" }).getByRole("img", { name: /240\.00 baht/ })).toBeVisible();
});

test("plan 10: the owner chooses whether a change applies to the current period", async ({ page }) => {
  const { app } = await openBill(page, 1280, { settings: THREE, canUpdateCurrent: true, promptPay: PROFILE, collections: [collection("2027-01-15", [["Nok", "unpaid"]])] });
  await expect(card(page)).toContainText("This period still has its original amounts.");
  await card(page).getByRole("button", { name: "Update this period" }).click();
  await expect(card(page).getByRole("button", { name: "Update this period" })).toHaveCount(0);
  expect(app.writes.filter((write) => write.endsWith("/update"))).toHaveLength(1);
});

test("a change made elsewhere is explained and the latest split is shown", async ({ page }) => {
  const { split } = await openBill(page, 375, { settings: THREE, promptPay: PROFILE, collections: [collection("2027-01-15", [["Nok", "unpaid"]])], failNext: { status: 412, error: "split_changed" } });
  split.view.settings = { ...THREE, members: THREE.members.slice(0, 1) };
  await card(page).getByRole("button", { name: "Edit split" }).click();
  await page.getByRole("dialog", { name: "Edit split" }).getByRole("button", { name: "Save split" }).click();
  await expect(card(page).getByRole("alert")).toHaveText("This split was changed somewhere else. The latest version is shown now.");
  await expect(card(page)).toContainText("2 people, split equally");
  await expect(detail(page)).toBeVisible();
});

test("plan 17: without PromptPay on the server the owner can still track payments", async ({ page }) => {
  await openBill(page, 375, { settings: THREE, promptPay: { available: false, profile: null }, collections: [collection("2027-01-15", [["Nok", "unpaid"]])] });
  await expect(card(page).getByRole("button", { name: /Show QR|PromptPay/ })).toHaveCount(0);
  await expect(card(page)).toContainText("QR codes aren’t available right now.");
  await card(page).getByRole("button", { name: "Mark Nok as paid" }).click();
  await expect(figure(page, "Collected")).toHaveText("฿104.75");
});

test("shows a verified provider rule with its official link and never says a split is allowed", async ({ page }) => {
  await openBill(page, 375, {}, bill(3, "Netflix", 41900, "2027-01-15"));
  const link = card(page).getByRole("link", { name: /Netflix Help Center/ });
  await expect(link).toHaveAttribute("href", "https://help.netflix.com/en/node/123277");
  await expect(card(page)).toContainText("can’t be shared outside your household");
});

test("shows the provider sharing rule in Thai while keeping the source name and official link unchanged", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("whatsubb.locale", "th");
  });
  await openBill(page, 375, {}, bill(3, "Netflix", 41900, "2027-01-15"));
  const thaiCard = page.getByRole("region", { name: "หารบิลกับเพื่อน" });
  const link = thaiCard.getByRole("link", { name: /Netflix Help Center/ });
  await expect(link).toHaveAttribute("href", "https://help.netflix.com/en/node/123277");
  await expect(thaiCard).toContainText("บัญชี Netflix ไม่สามารถแชร์นอกครัวเรือนเดียวกันได้");
  await expect(thaiCard).not.toContainText("can’t be shared outside your household");
});

test("the section stays out of the way when the API does not have it yet", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockApp(page, { bills: [{ ...STREAMBOX }] });
  await page.goto("/app/bills/");
  await page.getByRole("button", { name: /StreamBox/ }).first().click();
  await expect(detail(page).getByText("Attachments")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
});

test("plan 16: the PromptPay number can be removed in Account settings", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockApp(page, { bills: [{ ...STREAMBOX }] });
  const split = await mockSplit(page, STREAMBOX as never, { promptPay: PROFILE });
  await page.goto("/app/account/");
  const settings = page.getByRole("region", { name: "PromptPay for shared bills" });
  await expect(settings).toContainText("•••-•••-4567");
  await settings.getByRole("button", { name: "Remove", exact: true }).click();
  await settings.getByRole("button", { name: "Remove number" }).click();
  await expect(settings.getByRole("status")).toHaveText("PromptPay number removed. No new QR codes can be made.");
  await expect(settings).toContainText("No number saved");
  expect(split.view.promptPay.profile).toBeNull();
});

test("split summary separates unpaid names by period and follows payment and undo", async ({ page }) => {
  await openBill(page, 320, { settings: THREE, collections: [
    collection("2027-01-15", [["Nok", "paid"], ["Ploy", "unpaid"], ["Ton", "skipped"]]),
    collection("2026-12-15", [["Nok", "unpaid"]]),
  ] });
  const waiting = card(page).locator(".pulse-split-waiting");
  await expect(waiting).toHaveText(["Unpaid this period · Ploy", "Still unpaid · Nok (15 Dec)"]);
  await card(page).getByRole("button", { name: "Mark Ploy as paid" }).click();
  await expect(waiting).toHaveText(["Still unpaid · Nok (15 Dec)"]);
  await card(page).getByRole("button", { name: "Undo paid for Ploy" }).click();
  await expect(waiting).toHaveText(["Unpaid this period · Ploy", "Still unpaid · Nok (15 Dec)"]);
  await expectNoSideways(page);
});
