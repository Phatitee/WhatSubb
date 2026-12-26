import { expect, test, type Locator, type Page } from "@playwright/test";
import { bill, mockApp, space, vehicle } from "./app-fixtures";
import { chooseBillType, openManualAddBill, settled } from "./add-bill";

// One bill type dropdown in the manual form, Home and the user's own spaces. Synthetic data.
test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Runs once at explicit widths");
  await page.clock.setFixedTime(new Date("2027-01-10T10:00:00"));
});

const LONG_THAI = "ค่าใช้จ่ายบ้านพักตากอากาศของครอบครัวที่จังหวัดประจวบคีรีขันธ์".slice(0, 60);
const manual = (page: Page) => page.getByRole("dialog", { name: "Add manually" });
const edit = (page: Page) => page.getByRole("dialog", { name: "Edit bill" });
const typeButton = (form: Locator, label: string) => form.getByRole("button", { name: `Bill type: ${label}`, exact: true });
const save = (form: Locator) => form.getByRole("button", { name: "Save bill" });

function sent(page: Page, method: string, path: RegExp) {
  const bodies: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.method() === method && path.test(new URL(request.url()).pathname)) {
      bodies.push(request.postDataJSON() as Record<string, unknown>);
    }
  });
  return bodies;
}
const posts = (page: Page) => sent(page, "POST", /\/subscriptions$/);
const patches = (page: Page) => sent(page, "PATCH", /\/subscriptions\/[^/]+$/);

/** Nothing in the overlay or the page is wider than the screen, and the gutters are equal. */
async function expectNoSideways(page: Page, width: number) {
  const m = await page.evaluate(() => {
    const dialog = document.querySelector("dialog.pulse-flow")!;
    const body = dialog.querySelector<HTMLElement>(".pulse-flow-body")!;
    const foot = dialog.querySelector<HTMLElement>(".pulse-form-foot")!;
    const form = dialog.querySelector<HTMLElement>("form")!.getBoundingClientRect();
    const box = dialog.getBoundingClientRect();
    // The desktop sheet has a border, so gutters are measured inside the scrolling body.
    const inside = body.getBoundingClientRect().left;
    body.scrollLeft = 50;
    return {
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      body: body.scrollWidth - body.clientWidth,
      moved: body.scrollLeft,
      left: form.left - inside,
      right: inside + body.clientWidth - form.right,
      dialogLeft: box.left,
      dialogRight: box.right,
      foot: foot.getBoundingClientRect().bottom - box.bottom,
    };
  });
  expect(m.page).toBe(0);
  expect(m.body).toBe(0);
  expect(Math.abs(m.left - m.right)).toBeLessThanOrEqual(1);
  expect(m.dialogLeft).toBeGreaterThanOrEqual(0);
  expect(m.dialogRight).toBeLessThanOrEqual(width);
  expect(m.foot).toBeLessThanOrEqual(1);
}

test.describe("Bill type in Add manually", () => {
  test("plan 2: a vehicle bill shows once in All Bills, on its vehicle, in Schedule and in Calendar", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await mockApp(page);
    const posted = posts(page);
    await page.goto("/app/bills/");
    await openManualAddBill(page);
    const form = manual(page);
    await chooseBillType(form, "Vehicle");
    await form.getByLabel("Name", { exact: true }).fill("Civic");
    await form.getByRole("button", { name: "Save vehicle" }).click();
    await form.getByRole("radio", { name: "Annual vehicle tax" }).check();
    await expect(form.getByLabel(/^Amount per bill/)).toHaveValue("");
    await expect(form.getByLabel("Next billing date")).toHaveValue("");
    await form.getByLabel(/^Amount per bill/).fill("1155");
    await form.getByLabel("Next billing date").fill("2027-01-20");
    await save(form).click();
    await expect(form).toHaveCount(0);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ name: "Annual vehicle tax · Civic", cycle: "annual", amountInMinorUnits: 115500, category: "vehicle", vehicleRenewalType: "annual_tax" });
    await expect(page.locator(".billList article", { hasText: "Annual vehicle tax · Civic" })).toHaveCount(1);
    await page.goto("/app/");
    await expect(page.getByRole("button", { name: "View Annual vehicle tax · Civic on 20 January 2027" })).toHaveCount(1);
    await page.goto("/app/calendar/");
    await expect(page.getByRole("button", { name: "20 January 2027, Annual vehicle tax · Civic" })).toHaveCount(1);
  });

  test("plan 4: Other renewal needs a name of its own", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const civic = vehicle(1, "Civic");
    await mockApp(page, { vehicles: [civic] });
    const posted = posts(page);
    await page.goto("/app/bills/");
    await openManualAddBill(page);
    const form = manual(page);
    await chooseBillType(form, "Vehicle");
    await form.getByLabel("Vehicle", { exact: true }).selectOption(civic.id);
    await form.getByRole("radio", { name: "Other renewal" }).check();
    const name = form.getByLabel("Bill name");
    await expect(name).toHaveValue("");
    await expect(form.getByLabel("Billing cycle")).toHaveValue("monthly");
    await form.getByLabel(/^Amount per bill/).fill("300");
    await name.fill("   ");
    await save(form).click();
    await expect(form.getByRole("alert")).toContainText("Enter a bill name");
    await expect(name).toBeFocused();
    expect(posted).toHaveLength(0);
    // The field stays while typing, from the first letter on.
    await name.fill("");
    await name.pressSequentially("Parking permit");
    await expect(name).toHaveValue("Parking permit");
    await save(form).click();
    await expect(form).toHaveCount(0);
    expect(posted[0]).toMatchObject({ name: "Parking permit", cycle: "monthly", vehicleId: civic.id, vehicleRenewalType: "other" });
  });

  test("plan 5: switching from Vehicle to General keeps what was typed and drops the vehicle", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const civic = vehicle(1, "Civic");
    await mockApp(page, { vehicles: [civic] });
    const posted = posts(page);
    await page.goto("/app/bills/");
    await openManualAddBill(page);
    const form = manual(page);
    await form.getByLabel("Bill name").fill("ค่าจอดรถ");
    await form.getByLabel(/^Amount per bill/).fill("500");
    await form.getByLabel("Next billing date").fill("2027-02-01");
    await form.getByLabel("Send reminder").selectOption("7");
    await chooseBillType(form, "Vehicle");
    await form.getByLabel("Vehicle", { exact: true }).selectOption(civic.id);
    await form.getByRole("radio", { name: "Vehicle inspection" }).check();
    await expect(form.getByText("ค่าจอดรถ · Yearly")).toBeVisible();
    await chooseBillType(form, "General bill");
    await expect(form.getByLabel("Vehicle", { exact: true })).toHaveCount(0);
    await expect(form.getByLabel("Bill name")).toHaveValue("ค่าจอดรถ");
    await expect(form.getByLabel(/^Amount per bill/)).toHaveValue("500");
    await expect(form.getByLabel("Next billing date")).toHaveValue("2027-02-01");
    await expect(form.getByLabel("Send reminder")).toHaveValue("7");
    // The vehicle details are still there on the way back.
    await chooseBillType(form, "Vehicle");
    await expect(form.getByLabel("Vehicle", { exact: true })).toHaveValue(civic.id);
    await expect(form.getByRole("radio", { name: "Vehicle inspection" })).toBeChecked();
    await chooseBillType(form, "General bill");
    await save(form).click();
    await expect(form).toHaveCount(0);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      name: "ค่าจอดรถ", amountInMinorUnits: 50000, nextBillingDate: "2027-02-01", cycle: "monthly", reminderOffsets: [7], vehicleId: null, vehicleRenewalType: null,
    });
    expect(posted[0]).not.toHaveProperty("space");
  });

  test("plan 8: Home offers household templates without a price, and the bill stays in Home after a reload", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await mockApp(page);
    const posted = posts(page);
    await page.goto("/app/bills/");
    await openManualAddBill(page);
    const form = manual(page);
    const rail = form.getByRole("group", { name: "Quick bill templates" });
    await expect(rail.getByRole("button")).toHaveText([/YouTube Premium/, /Netflix/, /Spotify Premium/, /All templates/]);
    await chooseBillType(form, "Home");
    await expect(rail.getByRole("button")).toHaveText([/Rent/, /Electricity/, /Water/, /Home internet/, /All templates/]);
    await rail.getByRole("button", { name: "Rent" }).click();
    await expect(form.getByLabel("Bill name")).toHaveValue("Rent");
    await expect(form.getByLabel("Billing cycle")).toHaveValue("monthly");
    await expect(form.getByLabel(/^Amount per bill/)).toHaveValue("");
    await expect(form.locator("summary")).toContainText("Home & utilities");
    await form.getByLabel(/^Amount per bill/).fill("12000");
    await save(form).click();
    await expect(form).toHaveCount(0);
    expect(posted[0]).toMatchObject({ name: "Rent", space: "home", category: "home_utilities", vehicleId: null });
    await page.goto("/app/bills/?space=home");
    await expect(page.getByRole("button", { name: "Show bills: Home" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Home bills" }).locator("article")).toHaveCount(1);
  });

  test("a problem inside More options opens it and takes the user there", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await mockApp(page);
    await page.goto("/app/bills/");
    await openManualAddBill(page);
    const form = manual(page);
    await form.getByLabel("Bill name").fill("Trial");
    await form.getByLabel(/^Amount per bill/).fill("99");
    await form.getByLabel("Next billing date").fill("2027-02-01");
    await form.getByText("More options").click();
    await form.getByLabel("Trial end date").fill("2027-02-08");
    await form.getByText("More options").click();
    await expect(form.getByLabel("Trial end date")).toBeHidden();
    await save(form).click();
    await expect(form.getByLabel("Trial end date")).toBeFocused();
    await expect(form.getByLabel("Trial end date")).toBeInViewport();
    await expect(form.getByRole("alert")).toBeInViewport();
  });
});

test.describe("Create space in the form", () => {
  test("creates a space without losing the draft, and starts later bills in it only from its own view", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const state = await mockApp(page);
    const posted = posts(page);
    await page.goto("/app/bills/");
    await openManualAddBill(page);
    // Opening the form writes nothing.
    expect(state.writes).toEqual([]);
    const form = manual(page);
    await form.getByLabel("Bill name").fill("Coworking");
    await form.getByRole("button", { name: /^Bill type:/ }).click();
    await form.getByRole("button", { name: "Create space" }).click();
    const name = form.getByLabel("Space name");
    await expect(name).toBeFocused();
    await expect(typeButton(form, "General bill")).toBeVisible();
    for (const [bad, message] of [["  ", "Enter a name"], ["home", "app’s own choices"]]) {
      await name.fill(bad);
      await name.press("Enter");
      await expect(form.getByRole("alert")).toContainText(message);
    }
    expect(state.writes).toEqual([]);
    // Escape closes only the name field.
    await name.press("Escape");
    await expect(name).toHaveCount(0);
    await expect(typeButton(form, "General bill")).toBeFocused();
    await expect(form.getByLabel("Bill name")).toHaveValue("Coworking");

    await form.getByRole("button", { name: /^Bill type:/ }).click();
    await form.getByRole("button", { name: "Create space" }).click();
    await name.fill("  Work ");
    await name.press("Enter");
    await expect(typeButton(form, "Work")).toBeFocused();
    await expect(form.getByLabel("Bill name")).toHaveValue("Coworking");
    await form.getByLabel(/^Amount per bill/).fill("2500");
    await save(form).click();
    await expect(form).toHaveCount(0);
    expect(posted[0]).toMatchObject({ name: "Coworking", space: state.spaces[0].id, vehicleId: null, category: "other" });

    // All Bills starts an ordinary bill; the space's own view starts one there.
    await openManualAddBill(page);
    await expect(typeButton(manual(page), "General bill")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Show bills: All Bills" }).click();
    await page.getByRole("option", { name: /^Work/ }).click();
    await openManualAddBill(page);
    await expect(typeButton(manual(page), "Work")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.goto("/app/bills/?space=vehicles");
    await openManualAddBill(page);
    await expect(typeButton(manual(page), "Vehicle")).toBeVisible();
  });
});

test.describe("Bills filter and Manage spaces", () => {
  const work = space(1, "Work");
  const bills = () => [
    { ...bill(1, "Netflix", 41900, "2027-01-15") },
    { ...bill(2, "Rent", 1200000, "2027-02-01"), category: "home_utilities", space: "home" },
    { ...bill(3, "Coworking", 250000, "2027-01-25"), space: work.id },
    { ...bill(4, "Cloud backup", 9900, "2027-01-28"), space: work.id, category: "other" },
  ];

  test("plan 11: a group combines with search and category, and an empty group offers Add bill", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await mockApp(page, { bills: bills(), spaces: [{ ...work }, space(2, "Family")] });
    await page.goto("/app/bills/");
    const rows = page.locator(".billList article");
    await expect(rows).toHaveCount(4);
    await page.getByRole("button", { name: "Show bills: All Bills" }).click();
    await expect(page.getByRole("option")).toHaveText([/All Bills4/, /Vehicles0/, /Home1/, /Work2/, /Family0/]);
    await page.getByRole("option", { name: /^Work/ }).click();
    await expect(page).toHaveURL(new RegExp(`space=${work.id}$`));
    await expect(rows).toHaveCount(2);
    await page.getByRole("button", { name: /^Other/ }).click();
    await expect(rows).toHaveCount(1);
    await page.getByLabel("Search bills").fill("cowork");
    await expect(rows).toHaveCount(0);
    await page.getByRole("button", { name: "Clear search and filters" }).click();
    await expect(rows).toHaveCount(2);
    await page.reload();
    await expect(rows).toHaveCount(2);

    await page.getByRole("button", { name: "Show bills: Work" }).click();
    await page.getByRole("option", { name: /^Family/ }).click();
    await expect(page.getByText("No bills in Family yet.")).toBeVisible();
    await page.getByRole("button", { name: "Add bill to Family" }).click();
    await expect(typeButton(manual(page), "Family")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.goBack();
    await expect(page.getByRole("button", { name: "Show bills: Work" })).toBeVisible();
    // An address for a space that is gone explains itself.
    await page.goto("/app/bills/?space=60000000-0000-4000-8000-000000000099");
    await expect(page.getByText("This space isn’t available any more.", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Show all bills" }).click();
    await expect(rows).toHaveCount(4);
  });

  test("H1: a deep link still finds spaces and vehicles when /me answers late", async ({ page }) => {
    await mockApp(page, { bills: bills(), spaces: [{ ...work }], vehicles: [vehicle(1, "Civic")] });
    const early: string[] = [];
    let verified = false;
    await page.route("**/api/v1/me", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 800));
      verified = true;
      await route.fallback();
    });
    // The lists answer after /me, the order that used to drop them.
    await page.route(/\/api\/v1\/(spaces|vehicles)(\?|$)/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await route.fallback();
    });
    page.on("request", (request) => {
      if (!verified && /\/api\/v1\/(spaces|vehicles)/.test(request.url())) early.push(request.url());
    });
    await page.goto(`/app/bills/?space=${work.id}`);
    await expect(page.getByRole("button", { name: "Show bills: Work" })).toBeVisible();
    await expect(page.locator(".billList article")).toHaveCount(2);
    await expect(page.getByText("This space isn’t available any more.", { exact: false })).toHaveCount(0);
    await page.goto("/app/bills/?space=vehicles");
    await expect(page.getByRole("button", { name: /Civic/ }).first()).toBeVisible();
    await expect(page.getByText("Add your first vehicle")).toHaveCount(0);
    expect(early).toEqual([]);
  });

  test("plan 9: Manage spaces creates, renames and archives; the bills stay in All Bills", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const state = await mockApp(page, { bills: bills(), spaces: [{ ...work }] });
    await page.goto(`/app/bills/?space=${work.id}`);
    const filter = page.getByRole("button", { name: "Show bills: Work" });
    await filter.click();
    await page.getByRole("button", { name: "Manage spaces" }).click();
    const dialog = page.getByRole("dialog", { name: "Manage spaces" });
    await expect(dialog.getByText("Built in")).toHaveCount(2);
    await expect(dialog.getByRole("button", { name: /Home|Vehicles/ })).toHaveCount(0);

    await dialog.getByRole("button", { name: "Create space" }).click();
    await dialog.getByLabel("Space name").fill("work");
    await dialog.getByLabel("Space name").press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("You already have a space with this name.");
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await dialog.getByRole("button", { name: "Rename Work" }).click();
    await dialog.getByLabel("Space name").fill("Office");
    await dialog.getByRole("button", { name: "Save name" }).click();
    await expect(dialog.getByRole("button", { name: "Rename Office" })).toBeFocused();
    await dialog.getByRole("button", { name: "Archive Office" }).click();
    await expect(dialog.getByText("Its 2 bills become General bills.", { exact: false })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Keep space" })).toBeFocused();
    await dialog.getByRole("button", { name: "Keep space" }).click();
    expect(state.spaces).toHaveLength(1);
    await dialog.getByRole("button", { name: "Archive Office" }).click();
    await dialog.getByRole("button", { name: "Archive space" }).click();
    await expect(dialog.getByRole("button", { name: "Rename Office" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("button", { name: "Show bills: All Bills" })).toBeVisible();
    await expect(page.locator(".billList article")).toHaveCount(4);
    await expect(page.getByRole("status").filter({ hasText: "Office archived." })).toBeVisible();
  });

  test("plan 12: Edit opens with the saved place, Cancel changes nothing, and a failed save keeps the draft", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    const civic = vehicle(1, "Civic");
    const state = await mockApp(page, {
      vehicles: [civic],
      spaces: [{ ...work }],
      failBillSaves: 1,
      bills: [...bills(), { ...bill(5, "Vehicle tax · Civic", 115500, "2027-01-20"), cycle: "annual", category: "other", vehicleId: civic.id, vehicleRenewalType: "maintenance" }],
    });
    const patched = patches(page);
    await page.goto("/app/bills/?space=vehicles&vehicle=" + civic.id);
    await page.getByRole("button", { name: "Edit Vehicle tax · Civic" }).click();
    await expect(typeButton(edit(page), "Vehicle")).toBeVisible();
    // A type new bills no longer offer stays on the bill that has it.
    await expect(edit(page).getByRole("radio", { name: "Scheduled service" })).toBeChecked();
    await expect(edit(page).getByRole("group", { name: "Quick bill templates" })).toHaveCount(0);
    await chooseBillType(edit(page), "General bill");
    page.once("dialog", (confirm) => void confirm.accept());
    await edit(page).getByRole("button", { name: "Cancel" }).click();
    await expect(edit(page)).toHaveCount(0);
    expect(patched).toHaveLength(0);

    await page.getByRole("button", { name: "Edit Vehicle tax · Civic" }).click();
    const form = edit(page);
    await expect(typeButton(form, "Vehicle")).toBeVisible();
    await chooseBillType(form, "General bill");
    await form.getByLabel(/^Amount per bill/).fill("1200");
    await save(form).click();
    await expect(form.getByRole("alert")).toContainText("Couldn’t save");
    // The user stays at Save with the message beside it, not back at the first field.
    await expect(form.getByLabel("Bill name")).not.toBeFocused();
    await expect(save(form)).toBeFocused();
    await expect(form.getByRole("alert")).toBeInViewport();
    await expect(form.getByLabel(/^Amount per bill/)).toHaveValue("1200");
    await save(form).dblclick();
    await expect(form).toHaveCount(0);
    expect(patched).toHaveLength(2);
    expect(patched[1]).toMatchObject({ vehicleId: null, vehicleRenewalType: null, category: "other", amountInMinorUnits: 120000 });

    // From All Bills, a bill in a space still opens in that space and can move to Home.
    await page.goto("/app/bills/");
    await page.getByRole("button", { name: "Edit Coworking" }).click();
    await expect(typeButton(form, "Work")).toBeVisible();
    await chooseBillType(form, "Home");
    await save(form).click();
    await expect(form).toHaveCount(0);
    expect(patched[2]).toMatchObject({ space: "home", vehicleId: null });
    // An edit that leaves the place alone does not send it.
    await page.getByRole("button", { name: "Edit Rent" }).click();
    await expect(typeButton(form, "Home")).toBeVisible();
    await form.getByLabel("Bill name").fill("Condo rent");
    await save(form).click();
    await expect(form).toHaveCount(0);
    expect(patched[3]).not.toHaveProperty("space");
    expect(state.bills.find((b) => b.name === "Condo rent")).toMatchObject({ space: "home" });
  });

  test("plan 15: a slow vehicle list does not replace the vehicle the form opened with", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const civic = vehicle(1, "Civic");
    let release = () => {};
    const vehiclesReady = new Promise<void>((resolve) => { release = resolve; });
    await mockApp(page, {
      vehicles: [vehicle(2, "Jazz"), civic], vehiclesReady,
      bills: [{ ...bill(1, "Vehicle tax", 115500, "2027-01-20"), vehicleId: civic.id, vehicleRenewalType: "annual_tax" }],
    });
    const patched = patches(page);
    await page.goto("/app/bills/");
    await page.getByRole("button", { name: "Edit Vehicle tax" }).click();
    const form = edit(page);
    const select = form.getByLabel("Vehicle", { exact: true });
    await expect(select).toHaveValue(civic.id);
    release();
    await expect(select.locator("option:checked")).toHaveText("Civic");
    await save(form).click();
    await expect(form).toHaveCount(0);
    expect(patched[0]).toMatchObject({ vehicleId: civic.id });
  });
});

test.describe("Layout, keyboard and the on-screen keyboard", () => {
  const spaces = Array.from({ length: 20 }, (_, i) => space(i + 1, i === 18 ? LONG_THAI : i === 19 ? "A very long English space name that needs to be cut off here" : `Space ${i + 1}`));

  for (const width of [320, 390, 393, 768, 1280]) {
    test(`plan 16: at ${width}px 20 spaces and long names fit, with and without the keyboard`, async ({ page }) => {
      // Chromium has no on-screen keyboard, so the visible area is made smaller the way iOS reports it.
      await page.addInitScript(() => {
        const real = window.visualViewport!;
        const fake = Object.assign(new EventTarget(), { shrink: 0, scale: 1, offsetTop: 0, offsetLeft: 0 });
        Object.defineProperties(fake, { height: { get: () => real.height - fake.shrink }, width: { get: () => real.width } });
        Object.defineProperty(window, "visualViewport", { value: fake, configurable: true });
      });
      await page.setViewportSize({ width, height: 844 });
      await mockApp(page, { spaces, vehicles: [vehicle(1, LONG_THAI)] });
      await page.goto("/app/bills/");
      await page.getByRole("button", { name: "Show bills: All Bills" }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await page.keyboard.press("Escape");

      await openManualAddBill(page);
      const form = manual(page);
      await settled(form);
      await expectNoSideways(page, width);
      if (width < 960) {
        for (const label of ["Bill name", "Billing cycle"]) {
          expect(parseFloat(await form.getByLabel(label).evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
        }
      }
      await form.getByRole("button", { name: /^Bill type:/ }).click();
      const list = form.getByRole("listbox", { name: "Bill types" });
      await expect(list.getByRole("option")).toHaveCount(23);
      expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight && el.clientHeight <= 340)).toBe(true);
      await expectNoSideways(page, width);
      await list.getByRole("option", { name: LONG_THAI }).click();
      await expect(typeButton(form, LONG_THAI)).toBeVisible();
      await expectNoSideways(page, width);

      await chooseBillType(form, "Vehicle");
      await form.getByLabel("Vehicle", { exact: true }).selectOption({ label: LONG_THAI });
      await form.getByRole("radio", { name: /^Compulsory/ }).check();
      await expectNoSideways(page, width);

      if (width >= 960) return;
      await form.getByLabel("Next billing date").focus();
      await page.evaluate(() => {
        const vv = window.visualViewport as unknown as EventTarget & { shrink: number };
        vv.shrink = 420;
        vv.dispatchEvent(new Event("resize"));
      });
      await expectNoSideways(page, width);
      const area = await page.evaluate(() => {
        const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
        const field = document.activeElement!.getBoundingClientRect();
        return { bar: box(".pulse-flow-bar"), foot: box(".pulse-form-foot"), field, name: (document.activeElement as HTMLInputElement).name };
      });
      expect(area.name).toBe("nextBillingDate");
      expect(area.bar.top).toBeGreaterThanOrEqual(0);
      expect(area.foot.bottom).toBeLessThanOrEqual(424 + 1);
      expect(area.field.top).toBeGreaterThanOrEqual(area.bar.bottom - 1);
      expect(area.field.bottom).toBeLessThanOrEqual(area.foot.top + 1);

      // Pinching to zoom leaves the form its size.
      const before = await form.evaluate((el) => el.getBoundingClientRect().height);
      await page.evaluate(() => {
        const vv = window.visualViewport as unknown as EventTarget & { shrink: number; scale: number };
        vv.scale = 2;
        vv.shrink = 600;
        vv.dispatchEvent(new Event("resize"));
      });
      expect(await form.evaluate((el) => el.getBoundingClientRect().height)).toBe(before);
    });
  }

  test("plan 17: the bill type works by keyboard alone; Escape closes only the list and the page stays locked", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 500 });
    await mockApp(page, { spaces, bills: Array.from({ length: 12 }, (_, i) => bill(i + 1, `Bill ${i + 1}`, 1000, "2027-01-20")) });
    await page.goto("/app/bills/");
    await page.evaluate(() => window.scrollTo(0, 200));
    const add = page.locator(".pulse-header-actions").getByRole("button", { name: "Add bill" });
    await add.evaluate((el: HTMLElement) => el.focus({ preventScroll: true }));
    const scrolled = await page.evaluate(() => window.scrollY);
    await page.keyboard.press("Enter");
    // The first row is the template picker; Add manually is the next one.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    const form = manual(page);
    await expect(form.getByLabel("Bill name")).toBeFocused();
    await page.keyboard.type("Gym");

    await typeButton(form, "General bill").focus();
    await page.keyboard.press("Enter");
    await expect(form.getByRole("searchbox", { name: "Find a bill type" })).toBeFocused();
    await page.keyboard.type("space 1");
    await page.keyboard.press("Escape");
    await expect(form.getByRole("listbox")).toHaveCount(0);
    await expect(typeButton(form, "General bill")).toBeFocused();
    await expect(form.getByLabel("Bill name")).toHaveValue("Gym");
    expect(await page.evaluate(() => document.documentElement.classList.contains("pulse-scroll-lock"))).toBe(true);

    await page.keyboard.press("Enter");
    await page.keyboard.type("space 12");
    await page.keyboard.press("Enter");
    await expect(typeButton(form, "Space 12")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(form.getByRole("option", { name: "Space 12" })).toHaveAttribute("aria-selected", "true");
    // Past the last match comes the action, which is never a choice.
    await page.keyboard.type("nothing like this");
    await expect(form.getByText("Nothing matches.")).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(form.getByRole("button", { name: "Create space" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(typeButton(form, "Space 12")).toBeFocused();

    page.once("dialog", (confirm) => void confirm.accept());
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    await expect(add).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
    expect(await page.evaluate(() => document.documentElement.classList.contains("pulse-scroll-lock"))).toBe(false);
  });

  test("plan 18: only the template row moves sideways", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await mockApp(page);
    await page.goto("/app/bills/");
    await openManualAddBill(page);
    const form = manual(page);
    await settled(form);
    const rail = form.getByRole("group", { name: "Quick bill templates" });
    await rail.hover();
    await page.mouse.wheel(2000, 0);
    await expect.poll(() => rail.evaluate((el) => Math.round(el.scrollWidth - el.clientWidth - el.scrollLeft))).toBeLessThanOrEqual(1);
    await page.mouse.wheel(2000, 0);
    await form.getByLabel("Bill name").hover();
    await page.mouse.wheel(500, 0);
    expect(await form.locator(".pulse-flow-body").evaluate((el) => el.scrollLeft)).toBe(0);
    expect(await page.evaluate(() => [window.scrollX, Math.round(document.querySelector("dialog.pulse-flow")!.getBoundingClientRect().left)])).toEqual([0, 0]);
    const styles = await form.evaluate((el) => {
      const css = (s: string) => getComputedStyle(el.querySelector(s)!);
      return [css(".pulse-template-row").overscrollBehaviorX, css(".pulse-flow-body").overflowX, css(".pulse-flow-body").touchAction];
    });
    expect(styles[0]).toBe("contain");
    expect(styles[1]).toBe("hidden");
    expect(styles[2]).toContain("pinch-zoom");
  });
});
