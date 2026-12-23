import { expect, test, type Page } from "@playwright/test";
import { bill, mockApp, vehicle } from "./app-fixtures";
import { chooseBillType, openManualAddBill } from "./add-bill";

// C-10–C-15, C-25: vehicle bills and Spaces in Bills. All data is synthetic.
// These checks set their own viewport, so one browser project is enough.
test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Runs once at explicit widths");
  await page.clock.setFixedTime(new Date("2027-01-10T10:00:00"));
});

const manual = (page: Page) => page.getByRole("dialog", { name: "Add manually" });

function postedBills(page: Page) {
  const bodies: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/subscriptions") {
      bodies.push(request.postDataJSON() as Record<string, unknown>);
    }
  });
  return bodies;
}

function linkedBill(index: number, name: string, vehicleId: string, due: string, extra: Record<string, unknown> = {}) {
  return {
    ...bill(index, name, 115500, due),
    cycle: "annual",
    category: "vehicle",
    vehicleId,
    vehicleRenewalType: "annual_tax",
    ...extra,
  };
}

test.describe("Vehicle bills (AC01, AC03–AC06, AC11–AC13)", () => {
  for (const width of [390, 1280]) {
    test(`at ${width}px a normal bill saves with no vehicle and no extra step`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockApp(page);
      const posted = postedBills(page);
      await page.goto("/app/bills/");
      await openManualAddBill(page);
      const form = manual(page);
      await expect(form.getByRole("button", { name: "Bill type: General bill" })).toBeVisible();
      await expect(form.getByText("Related to")).toHaveCount(0);
      await expect(form.getByLabel("Vehicle", { exact: true })).toHaveCount(0);
      await form.getByLabel("Bill name").fill("Netflix");
      await form.getByLabel(/^Amount per bill/).fill("419");
      await form.getByRole("button", { name: /^Save/ }).click();
      await expect(form).toHaveCount(0);
      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({ name: "Netflix", amountInMinorUnits: 41900, vehicleId: null, vehicleRenewalType: null });
      expect(posted[0]).not.toHaveProperty("space");
    });
  }

  test("adds a vehicle inside the bill form without losing what was typed", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await mockApp(page);
    const posted = postedBills(page);
    await page.goto("/app/bills/");
    await openManualAddBill(page);
    const form = manual(page);
    await form.getByLabel(/^Amount per bill/).fill("1155");
    await form.getByLabel("Next billing date").fill("2027-01-20");
    await chooseBillType(form, "Vehicle");

    // No vehicle yet, so the small add form opens by itself.
    const name = form.getByLabel("Name", { exact: true });
    await expect(name).toBeFocused();
    await name.fill("Civic");
    await form.getByLabel("Registration (optional)").fill("1AB 2345");
    await form.getByRole("button", { name: "Save vehicle" }).click();
    await expect(form.getByLabel("Vehicle", { exact: true })).toHaveValue(/30000000-/);
    await expect(form.getByLabel(/^Amount per bill/)).toHaveValue("1155");
    await expect(form.getByLabel("Next billing date")).toHaveValue("2027-01-20");

    // One set of controls for the type, and no streaming templates.
    await expect(form.getByRole("group", { name: "Renewal type" }).getByRole("radio")).toHaveCount(5);
    await expect(form.getByRole("group", { name: "Quick bill templates" })).toHaveCount(0);
    await form.getByRole("radio", { name: "Annual vehicle tax" }).check();
    await expect(form.getByText("Annual vehicle tax · Civic · Yearly")).toBeVisible();
    await expect(form.getByLabel("Bill name")).toHaveCount(0);
    await form.getByRole("button", { name: "Edit name and billing cycle" }).click();
    await expect(form.getByLabel("Bill name")).toBeFocused();
    await expect(form.getByLabel("Bill name")).toHaveValue("Annual vehicle tax · Civic");
    await expect(form.getByLabel("Billing cycle")).toHaveValue("annual");
    await form.getByText("More options").click();
    await expect(form.getByLabel("Category")).toHaveValue("vehicle");
    await form.getByRole("button", { name: /^Save/ }).click();
    await expect(form).toHaveCount(0);

    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      name: "Annual vehicle tax · Civic",
      amountInMinorUnits: 115500,
      cycle: "annual",
      vehicleRenewalType: "annual_tax",
      nextBillingDate: "2027-01-20",
    });
    // One row in All bills, with the vehicle as a quiet label.
    const rows = page.locator(".billList article", { hasText: "Annual vehicle tax · Civic" });
    await expect(rows).toHaveCount(1);
    await expect(rows.locator(".pulse-bill-vehicle")).toHaveText(" · Civic");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test("M2: a vehicle archived on another device is explained, and the draft is kept", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const civic = vehicle(1, "Civic");
    const jazz = vehicle(2, "Jazz");
    const state = await mockApp(page, { vehicles: [civic, jazz] });
    await page.route("**/api/v1/subscriptions", async (route) => {
      const request = route.request();
      if (request.method() === "POST" && (request.postDataJSON() as { vehicleId: string }).vehicleId === civic.id) {
        state.vehicles = [{ ...civic, archivedAt: "2027-01-10T03:00:00.000Z", version: 2 }, jazz];
        return route.fulfill({ status: 400, json: { error: "vehicle_unavailable", message: "Invalid vehicle" } });
      }
      return route.fallback();
    });
    const posted = postedBills(page);
    await page.goto("/app/bills/");
    await openManualAddBill(page);
    const form = manual(page);
    await chooseBillType(form, "Vehicle");
    const select = form.getByLabel("Vehicle", { exact: true });
    await select.selectOption(civic.id);
    await form.getByRole("radio", { name: "Annual vehicle tax" }).check();
    await form.getByLabel(/^Amount per bill/).fill("1155");
    await form.getByLabel("Next billing date").fill("2027-01-20");
    await form.getByRole("button", { name: /^Save/ }).click();

    await expect(form.getByRole("alert").filter({ hasText: "That vehicle is no longer available." })).toBeVisible();
    await expect(select).toHaveValue("");
    await expect(select.getByRole("option", { name: "Civic" })).toHaveCount(0);
    await expect(form.getByLabel(/^Amount per bill/)).toHaveValue("1155");
    await expect(form.getByLabel("Next billing date")).toHaveValue("2027-01-20");
    await expect(form.getByRole("radio", { name: "Annual vehicle tax" })).toBeChecked();

    await select.selectOption(jazz.id);
    await form.getByRole("button", { name: /^Save/ }).click();
    await expect(form).toHaveCount(0);
    expect(posted[posted.length - 1]).toMatchObject({ vehicleId: jazz.id, amountInMinorUnits: 115500 });
  });

  test("Add bill on a vehicle opens the same form with that vehicle chosen", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const civic = vehicle(1, "Civic");
    await mockApp(page, { vehicles: [civic, vehicle(2, "Jazz")] });
    await page.goto(`/app/bills/?space=vehicles&vehicle=${civic.id}`);
    const header = page.getByRole("region", { name: "Civic", exact: true });
    await expect(header).toBeVisible();
    await header.getByRole("button", { name: "Add bill" }).click();
    const form = manual(page);
    await expect(form).toBeVisible();
    await expect(form.getByRole("button", { name: "Bill type: Vehicle" })).toBeVisible();
    await expect(form.getByLabel("Vehicle", { exact: true })).toHaveValue(civic.id);
    await expect(form.getByLabel("Vehicle", { exact: true })).toBeFocused();
    await form.getByText("More options").click();
    await expect(form.getByLabel("Category")).toHaveValue("vehicle");
  });

  test("one vehicle is reached through Vehicles; its link, Back and refresh keep working", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    const vehicles = Array.from({ length: 20 }, (_, i) => vehicle(i + 1, `Car ${i + 1}`));
    await mockApp(page, { vehicles, bills: [linkedBill(1, "Annual vehicle tax · Car 17", vehicles[16].id, "2027-01-20")] });
    await page.goto("/app/bills/");
    const filter = page.getByRole("button", { name: "Show bills: All Bills" });
    await filter.focus();
    await page.keyboard.press("Enter");
    const list = page.getByRole("listbox", { name: "Bill groups" });
    await expect(list.getByRole("option")).toHaveCount(3);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/space=vehicles$/);
    await page.getByRole("button", { name: /^Car 17/ }).click();
    await expect(page).toHaveURL(new RegExp(`space=vehicles&vehicle=${vehicles[16].id}`));
    await expect(page.getByRole("region", { name: "Car 17", exact: true })).toBeVisible();
    await expect(page.locator(".billList article")).toHaveCount(1);
    await page.reload();
    await expect(page.getByRole("region", { name: "Car 17", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.goBack();
    await expect(page.getByRole("region", { name: "Vehicles" })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("button", { name: "Show bills: All Bills" })).toBeVisible();
  });

  test("the Vehicles view shows an empty state with a first action", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await mockApp(page, { bills: [bill(1, "Netflix", 41900, "2027-01-15")] });
    await page.goto("/app/bills/?space=vehicles");
    await expect(page.getByText("Add a vehicle to keep its tax, insurance and inspection dates together.")).toBeVisible();
    await page.getByRole("button", { name: "Add your first vehicle" }).click();
    const dialog = page.getByRole("dialog", { name: "Add vehicle" });
    await dialog.getByLabel("Name", { exact: true }).fill("Scooter");
    await dialog.getByRole("button", { name: "Add vehicle" }).click();
    await expect(page.getByRole("region", { name: "Scooter", exact: true })).toBeVisible();
  });

  test("archiving asks what happens to active bills before it can be confirmed", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const civic = vehicle(1, "Civic");
    const state = await mockApp(page, {
      vehicles: [civic],
      bills: [
        linkedBill(1, "Annual vehicle tax · Civic", civic.id, "2027-01-20"),
        linkedBill(2, "Car insurance · Civic", civic.id, "2027-02-05", { vehicleRenewalType: "voluntary_insurance" }),
      ],
    });
    await page.goto(`/app/bills/?space=vehicles&vehicle=${civic.id}`);
    const archive = page.getByRole("button", { name: "Archive" });
    await archive.click();
    const dialog = page.getByRole("dialog", { name: "Archive Civic?" });
    await expect(dialog.getByText("It has 2 active bills.", { exact: false })).toBeVisible();
    const confirm = dialog.getByRole("button", { name: "Archive vehicle" });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel(/^Stop tracking them/).check();
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "Civic archived." })).toBeVisible();
    expect(state.bills.every((b) => b.status === "cancelled")).toBe(true);
  });

  test("a failed save keeps the form and a retry saves one bill", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const civic = vehicle(1, "Civic");
    const state = await mockApp(page, { vehicles: [civic], failBillSaves: 1 });
    await page.goto("/app/bills/");
    await openManualAddBill(page);
    const form = manual(page);
    await form.getByLabel(/^Amount per bill/).fill("645.21");
    await chooseBillType(form, "Vehicle");
    await form.getByLabel("Vehicle", { exact: true }).selectOption(civic.id);
    await form.getByRole("radio", { name: /^Compulsory insurance/ }).check();
    await form.getByRole("button", { name: /^Save/ }).click();
    await expect(form.getByRole("alert")).toContainText("Couldn’t save");
    await expect(form.getByText("Compulsory insurance · Civic · Yearly")).toBeVisible();
    await expect(form.getByLabel("Vehicle", { exact: true })).toHaveValue(civic.id);
    await form.getByRole("button", { name: /^Save/ }).click();
    await expect(form).toHaveCount(0);
    expect(state.bills).toHaveLength(1);
  });

  test("Schedule labels a vehicle bill with its vehicle", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const civic = vehicle(1, "Civic");
    await mockApp(page, { vehicles: [civic], bills: [linkedBill(1, "Vehicle tax", civic.id, "2027-01-20")] });
    await page.goto("/app/");
    const card = page.locator(".pulse-bill-card", { hasText: "Vehicle tax" });
    await expect(card.first()).toBeVisible();
    await expect(card.first().locator(".pulse-bill-vehicle")).toHaveText(" · Civic");
  });
});
