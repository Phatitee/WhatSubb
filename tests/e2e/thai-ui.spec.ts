import { expect, test, type Page } from "@playwright/test";
import { bill, mockApp, OWNER, space, vehicle } from "./app-fixtures";

function sampleBills() {
  return [
    bill(1, "Netflix", 41900, "2027-01-12"),
    {
      ...bill(2, "Spotify", 13900, "2027-01-18"),
      category: "subscription",
    },
    {
      ...bill(3, "ภาษีรถประจำปี Civic", 185000, "2027-02-10"),
      cycle: "annual",
      category: "vehicle",
      vehicleId: "30000000-0000-4000-8000-000000000001",
      vehicleRenewalType: "annual_tax",
    },
    {
      ...bill(4, "iCloud+", 999, "2027-01-22"),
      currency: "USD",
    },
  ];
}

async function mockAppWithLocale(
  page: Page,
  options: {
    signedIn?: boolean;
    accountLocale?: "en" | "th" | null;
    bills?: ReturnType<typeof sampleBills>;
  } = {},
) {
  let accountLocale = options.accountLocale ?? null;
  const localePatches: Array<unknown> = [];

  await mockApp(page, {
    signedIn: options.signedIn ?? true,
    bills: options.bills ?? sampleBills(),
    vehicles: [vehicle(1, "Civic", { registration: "1กข 4242", makeModel: "Honda Civic" })],
    spaces: [space(1, "งาน")],
  });

  // Override /me to serve and capture account locale preference (LIFO priority in Playwright).
  await page.route("**/api/v1/me", async (route) => {
    const req = route.request();
    if (options.signedIn === false) {
      await route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
      return;
    }
    if (req.method() === "PATCH") {
      const body = (req.postDataJSON() ?? {}) as Record<string, unknown>;
      if ("locale" in body) {
        localePatches.push(body.locale);
        accountLocale = body.locale === "th" ? "th" : body.locale === "en" ? "en" : null;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ...OWNER, locale: accountLocale }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...OWNER, locale: accountLocale }),
    });
  });

  return { localePatches };
}

test.describe("Thai UI (bilingual switching, Buddhist era, persistence, layout)", () => {
  test("login page switches language instantaneously, preserves typed input, and updates <html lang>", async ({
    page,
  }) => {
    await mockAppWithLocale(page, { signedIn: false });
    await page.goto("/login/");

    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(
      page.getByRole("heading", { name: "Know every bill before it hits" }),
    ).toBeVisible();

    const emailInput = page.getByLabel("Email address");
    const passwordInput = page.getByLabel("Password", { exact: true });
    await emailInput.fill("ploy.thai@example.test");
    await passwordInput.fill("MySecret123!");

    // Switch to Thai via the animated language switch
    const switchGroup = page.getByRole("group", { name: "Choose language" });
    await switchGroup.getByRole("button", { name: "ไทย" }).click();

    await expect(page.locator("html")).toHaveAttribute("lang", "th");
    await expect(
      page.getByRole("heading", { name: "รู้ทุกบิลล่วงหน้าก่อนถูกตัดเงิน" }),
    ).toBeVisible();

    // Typed input must remain intact after instant switch
    await expect(page.getByLabel("อีเมล")).toHaveValue("ploy.thai@example.test");
    await expect(page.getByLabel("รหัสผ่าน", { exact: true })).toHaveValue("MySecret123!");

    // Saved choice wins over browser language on reload without wrong-language flash
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "th");
    await expect(
      page.getByRole("heading", { name: "รู้ทุกบิลล่วงหน้าก่อนถูกตัดเงิน" }),
    ).toBeVisible();

    // Switch back to English via keyboard
    const thaiSwitch = page.getByRole("group", { name: "เลือกภาษา" });
    const enBtn = thaiSwitch.getByRole("button", { name: "EN" });
    await enBtn.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(
      page.getByRole("group", { name: "Choose language" }).getByRole("button", { name: "EN" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  test("browser locale th-TH opens landing and app in Thai automatically, with Buddhist era and ASCII digits", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      locale: "th-TH",
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "whatsubb.installGuide.v1",
        JSON.stringify({ snoozedUntil: null, optedOut: true, installed: false }),
      );
    });

    await mockAppWithLocale(page, { signedIn: false });
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "th");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("บิล");
    await expect(page.locator("body")).not.toContainText(/[๐-๙]/);

    // Signed-in app screens show Thai copy, Buddhist-era years (2570 for 2027), and ASCII digits
    await mockAppWithLocale(page, { signedIn: true, accountLocale: null });
    await page.goto("/app/");
    await expect(page.locator("html")).toHaveAttribute("lang", "th");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("บิลของฉัน");
    await expect(page.locator("body")).not.toContainText(/[๐-๙]/);

    // Calendar shows Buddhist-era year (2569/2570/etc.) and finishes loading bills
    await page.goto("/app/calendar/");
    await expect(page.locator("#pulse-calendar-title")).toHaveText(/25[67]\d/);
    await expect(page.locator("body")).not.toContainText(/[๐-๙]/);

    // Bills screen loads bills (never stuck on skeleton), shows Thai labels and consistent wording ("กลุ่มบิล", "รถ")
    await page.goto("/app/bills/");
    await expect(page.getByRole("heading", { name: "บิลทั้งหมดของคุณ" })).toBeVisible();
    await expect(page.getByText("Netflix")).toBeVisible();
    await expect(page.getByText("ภาษีรถประจำปี Civic")).toBeVisible();
    await expect(page.locator("body")).toContainText("บาท");
    await expect(page.locator("body")).not.toContainText("รถยนต์");
    await expect(page.locator("body")).not.toContainText(/[๐-๙]/);

    await context.close();
  });

  test("Account switcher saves locale to /api/v1/me and applies across a fresh device", async ({
    page,
    browser,
  }) => {
    const { localePatches } = await mockAppWithLocale(page, {
      signedIn: true,
      accountLocale: null,
    });
    await page.goto("/app/account/");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("heading", { name: "Display language" })).toBeVisible();

    // Switch to Thai inside Account settings
    const langCard = page.getByRole("region", { name: "Display language" });
    await langCard.getByRole("button", { name: /ภาษาไทย/ }).click();

    await expect(page.locator("html")).toHaveAttribute("lang", "th");
    await expect(page.getByRole("heading", { name: "ภาษาที่แสดง" })).toBeVisible();
    await expect(page.getByRole("status")).toContainText("บันทึกภาษาที่แสดงแล้ว");
    await expect.poll(() => localePatches).toContain("th");

    // Simulate a second device (fresh browser context, en-US, empty localStorage) where /me returns locale: "th"
    const device2 = await browser.newContext({
      locale: "en-US",
      viewport: { width: 1280, height: 800 },
    });
    const page2 = await device2.newPage();
    await page2.addInitScript(() => {
      window.localStorage.setItem(
        "whatsubb.installGuide.v1",
        JSON.stringify({ snoozedUntil: null, optedOut: true, installed: false }),
      );
    });
    await mockAppWithLocale(page2, { signedIn: true, accountLocale: "th" });
    await page2.goto("/app/");
    await expect(page2.locator("html")).toHaveAttribute("lang", "th");
    await expect(page2.getByRole("heading", { level: 1 })).toHaveText("บิลของฉัน");
    await device2.close();
  });

  test("Thai UI fits cleanly without horizontal overflow at 320, 375, 768, and 1440 px", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("whatsubb.locale", "th");
    });

    const widths = [320, 375, 768, 1440];

    // Guest screens
    await mockAppWithLocale(page, { signedIn: false });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      for (const route of ["/", "/login/"]) {
        await page.goto(route);
        await expect(page.locator("html")).toHaveAttribute("lang", "th");
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(scrollWidth, `${route} at ${width}px`).toBeLessThanOrEqual(width);
      }
    }

    // Signed-in screens
    await mockAppWithLocale(page, { signedIn: true, accountLocale: "th" });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      for (const route of ["/app/", "/app/bills/", "/app/calendar/", "/app/account/"]) {
        await page.goto(route);
        await expect(page.locator("html")).toHaveAttribute("lang", "th");
        await page.waitForTimeout(150);
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(scrollWidth, `${route} at ${width}px`).toBeLessThanOrEqual(width);
      }
    }
  });

  test("landing page first visible paint in Thai stays close to English and never flashes English", async ({
    browser,
  }) => {
    const measure = async (savedLocale: "en" | "th") => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const p = await ctx.newPage();
      await p.addInitScript((loc) => {
        window.localStorage.setItem("whatsubb.locale", loc);
        // Track whether English headline was ever visible while opacity > 0
        (window as unknown as Record<string, unknown>).__flashedEn = false;
        const check = () => {
          const op = parseFloat(getComputedStyle(document.body || document.documentElement).opacity || "1");
          const h1 = document.querySelector("h1")?.textContent ?? "";
          if (op > 0.1 && /Every recurring bill/i.test(h1)) {
            (window as unknown as Record<string, unknown>).__flashedEn = true;
          }
          if (op > 0.1 && h1.trim().length > 0 && !(window as unknown as Record<string, unknown>).__firstVisibleMs) {
            (window as unknown as Record<string, unknown>).__firstVisibleMs = performance.now();
          } else if (!(window as unknown as Record<string, unknown>).__firstVisibleMs) {
            requestAnimationFrame(check);
          }
        };
        requestAnimationFrame(check);
      }, savedLocale);
      await p.route("**/api/v1/me", (r) => r.fulfill({ status: 401, contentType: "application/json", body: "{}" }));
      await p.goto("/", { waitUntil: "load" });
      await p.waitForFunction(() => Boolean((window as unknown as Record<string, unknown>).__firstVisibleMs));
      const result = await p.evaluate(() => ({
        firstVisibleMs: (window as unknown as Record<string, number>).__firstVisibleMs,
        flashedEn: (window as unknown as Record<string, boolean>).__flashedEn,
        lang: document.documentElement.lang,
      }));
      await ctx.close();
      return result;
    };

    const en = await measure("en");
    const th = await measure("th");
    expect(th.lang).toBe("th");
    expect(th.flashedEn).toBe(false);
    // Thai first visible paint must stay within 500ms of English (no long blank hide)
    expect(th.firstVisibleMs - en.firstVisibleMs).toBeLessThan(500);
  });
});
