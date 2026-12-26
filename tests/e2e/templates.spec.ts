import { expect, test, type Page } from "@playwright/test";
import { mockApp } from "./app-fixtures";
import { openAddChooser, openManualAddBill, settled } from "./add-bill";

/** C-06: bill templates. Synthetic data only. */

const picker = (page: Page) => page.getByRole("dialog", { name: "Pick a template" });
const manual = (page: Page) => page.getByRole("dialog", { name: "Add manually" });

async function openPicker(page: Page) {
  await page.goto("/app/bills/");
  await openAddChooser(page);
  await page.getByRole("button", { name: /^Pick a template/ }).click();
  await expect(picker(page)).toBeVisible();
}

function posts(page: Page) {
  const bodies: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/v1/subscriptions")) bodies.push(request.postDataJSON());
  });
  return bodies;
}

test("plan 1, 3: a template fills in the bill, leaves the amount to the user, and saves", async ({ page }) => {
  await mockApp(page);
  const posted = posts(page);
  await openPicker(page);
  await picker(page).getByRole("button", { name: "Netflix", exact: true }).click();
  const form = manual(page);
  await expect(form.getByRole("group", { name: "From a template" })).toContainText("Netflix");
  await expect(form.getByLabel("Bill name")).toHaveValue("Netflix");
  await expect(form.getByLabel(/^Amount per bill/)).toHaveValue("");
  await expect(form.getByLabel(/^Amount per bill/)).toBeFocused();
  await expect(form.getByLabel("Next billing date (optional)")).toHaveValue("");
  await expect(form.getByRole("group", { name: "Quick bill templates" })).toHaveCount(0);
  await form.getByLabel(/^Amount per bill/).fill("419");
  await form.getByRole("button", { name: "Save bill" }).click();
  await expect(form).toHaveCount(0);
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({
    name: "Netflix", amountInMinorUnits: 41900, currency: "THB", cycle: "monthly", category: "subscription", logo: "si:netflix", nextBillingDate: null,
  });
});

test("plan 2: search finds bills in Thai and English, Enter takes the first, and no match offers a blank bill", async ({ page }) => {
  await mockApp(page);
  await openPicker(page);
  const search = picker(page).getByRole("searchbox", { name: "Search bills and services" });
  await search.fill("ค่าไฟ");
  await expect(picker(page).getByRole("button", { name: /^Electricity/ })).toHaveCount(3);
  await search.fill("no such bill");
  await expect(picker(page).getByRole("status")).toContainText("No template for “no such bill” yet.");
  await picker(page).getByRole("button", { name: /Start a blank bill called/ }).click();
  await expect(manual(page).getByLabel("Bill name")).toHaveValue("no such bill");

  // Back goes to the picker; a template then replaces the name in the same draft.
  await manual(page).getByLabel(/^Amount per bill/).fill("250");
  await manual(page).getByRole("button", { name: "Back" }).click();
  await search.fill("กฟน");
  await search.press("Enter");
  await expect(manual(page).getByLabel("Bill name")).toHaveValue("Electricity (MEA)");
  await expect(manual(page).getByLabel(/^Amount per bill/)).toHaveValue("250");
  await expect(manual(page).getByLabel("Billing cycle")).toHaveValue("variable");
});

test("start from blank is one tap away, and Change returns to the picker", async ({ page }) => {
  await mockApp(page);
  await openPicker(page);
  await picker(page).getByRole("button", { name: "Start from blank" }).click();
  await expect(manual(page).getByLabel("Bill name")).toHaveValue("");
  await expect(manual(page).getByRole("group", { name: "From a template" })).toHaveCount(0);
  await manual(page).getByRole("button", { name: "All templates" }).click();
  await picker(page).getByRole("group", { name: "Template groups" }).getByRole("button", { name: "Music" }).click();
  await expect(picker(page).getByRole("heading", { level: 3 })).toHaveText(["Music"]);
  await picker(page).getByRole("button", { name: /^Spotify Premium/ }).click();
  await manual(page).getByRole("button", { name: "Change template" }).click();
  await picker(page).getByRole("button", { name: "Back" }).click();
  await expect(manual(page).getByLabel("Bill name")).toHaveValue("Spotify Premium");
});

test("Thai: names, groups and the saved bill use the user's language", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("whatsubb.locale", "th"));
  await mockApp(page);
  const posted = posts(page);
  await page.goto("/app/bills/");
  // The shell around the picker is translated separately, so either wording opens it.
  await page.getByRole("button", { name: /^(Add bill|เพิ่มบิล)$/ }).click();
  await page.getByRole("button", { name: /^เลือกจากแม่แบบ/ }).click();
  const dialog = page.getByRole("dialog", { name: "เลือกแม่แบบเพิ่มบิล" });
  await dialog.getByRole("button", { name: "ค่าไฟ", exact: true }).click();
  await expect(page.locator('[name="name"]')).toHaveValue("ค่าไฟ");
  await expect(page.getByRole("group", { name: "จากแม่แบบ" })).toContainText("ยอดไม่คงที่ · THB · บ้านและสาธารณูปโภค");
  await page.locator('[name="amount"]').fill("1250.50");
  await page.locator('.pulse-form-actions [type="submit"]').click();
  await expect.poll(() => posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ name: "ค่าไฟ", amountInMinorUnits: 125050, cycle: "variable" });
});

for (const width of [320, 375, 768, 1440]) {
  test(`${width}px: the picker and the form never move sideways, and every target is reachable`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 700 ? 667 : 900 });
    await mockApp(page);
    await openPicker(page);
    await settled(picker(page));
    const overflow = () => page.locator(".pulse-flow-body").evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    const small = await picker(page).locator(".pulse-tpl-tile, .pulse-tpl-row").evaluateAll((els) =>
      els.filter((el) => el.getBoundingClientRect().height < 44 || el.getBoundingClientRect().width < 44).length);
    expect(small).toBe(0);
    await picker(page).getByRole("button", { name: "Home internet", exact: true }).click();
    await settled(manual(page));
    expect(await overflow()).toBeLessThanOrEqual(0);
  });
}

test("reduced motion: the header is in place at once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockApp(page);
  await openPicker(page);
  await picker(page).getByRole("button", { name: "Netflix", exact: true }).click();
  const header = manual(page).getByRole("group", { name: "From a template" });
  await expect(header).toBeVisible();
  expect(await header.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => Number(a.effect?.getTiming().duration) > 1).length)).toBe(0);
});
