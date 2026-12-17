import { expect, test, type Page } from "@playwright/test";

async function mockSession(page: Page, signedIn: boolean) {
  let active = signedIn;
  await page.route("**/api/v1/me", async (route) => {
    if (!active) {
      await route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
      return;
    }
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
    if (!active) {
      await route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: "[]",
    });
  });
  await page.route("**/api/v1/auth/logout", async (route) => {
    active = false;
    await route.fulfill({ status: 204, body: "" });
  });
}

test("Row 17: without a session, /app/ and /tracker/ send you to /login/", async ({
  page,
}) => {
  await mockSession(page, false);

  await page.goto("/app/");
  await expect(page).toHaveURL(/\/login\/$/);
  await expect(
    page.getByRole("heading", { name: "Know every bill before it hits" }),
  ).toBeVisible();

  await page.goto("/tracker/");
  await expect(page).toHaveURL(/\/login\/$/);
  await expect(
    page.getByRole("heading", { name: "Know every bill before it hits" }),
  ).toBeVisible();
});

test("Row 18: with a session, opening / or /login/ goes straight to /app/", async ({
  page,
}) => {
  await mockSession(page, true);

  await page.goto("/");
  await expect(page).toHaveURL(/\/app\/$/);
  await expect(page.getByRole("button", { name: "Ploy" })).toBeVisible();

  await page.goto("/login/");
  await expect(page).toHaveURL(/\/app\/$/);
  await expect(page.getByRole("button", { name: "Ploy" })).toBeVisible();

  await page.goto("/tracker/");
  await expect(page).toHaveURL(/\/app\/$/);
});

test("Row 19: landing and sign-in pages fit 320 px and sign-in works by keyboard", async ({
  page,
}) => {
  await mockSession(page, false);
  await page.setViewportSize({ width: 320, height: 640 });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText("Coming soon").first()).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);

  await page.goto("/login/");
  await expect(
    page.getByRole("heading", { name: "Know every bill before it hits" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);

  const google = page.getByRole("link", { name: "Continue with Google" });
  const email = page.getByLabel("Email address");
  const password = page.getByLabel("Password", { exact: true });
  const showToggle = page.getByRole("button", { name: "Show password" });
  const submit = page.getByRole("button", { name: "Sign in", exact: true });

  await google.focus();
  await expect(google).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(email).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(password).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(showToggle).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(submit).toBeFocused();
});

test("Row 20: sign out from the account menu returns to /login/", async ({
  page,
}) => {
  await mockSession(page, true);
  await page.goto("/app/");
  const accountTrigger = page.getByRole("button", { name: "Ploy" });
  await expect(accountTrigger).toBeVisible();
  await accountTrigger.click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login\/$/);
});

test("AC 13: /terms/ and /privacy/ show Thai drafts marked ฉบับร่าง and fit 320 px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const route of ["/terms/", "/privacy/"]) {
    await page.goto(route);
    await expect(page.getByText("ฉบับร่าง", { exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
  }
});
