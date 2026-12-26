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
    const billsMain = page.getByRole("main");
    await expect(billsMain.getByRole("heading", { name: "บิลทั้งหมดของคุณ" })).toBeVisible();
    await expect(billsMain.getByText("Netflix", { exact: true })).toBeVisible();
    await expect(billsMain.getByText("ภาษีรถประจำปี Civic", { exact: true })).toBeVisible();
    const payBtn = billsMain.getByRole("button", { name: "บันทึกว่าจ่าย Netflix" });
    await expect(payBtn).toBeVisible();
    expect((await payBtn.innerText()).trim()).toBe("บันทึกว่าจ่าย");
    await expect(billsMain).toContainText("บาท");
    await expect(billsMain).not.toContainText("รถยนต์");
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
    await expect(
      page.getByRole("main").getByRole("status").filter({ hasText: "บันทึกภาษาที่แสดงแล้ว" }),
    ).toBeVisible();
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
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(scrollWidth, `${route} at ${width}px`).toBeLessThanOrEqual(width);
      }
    }

    // Signed-in screens
    const signedInRoutes: Array<{ route: string; ready: () => ReturnType<Page["locator"]> }> = [
      { route: "/app/", ready: () => page.getByRole("heading", { level: 1, name: "บิลของฉัน" }) },
      { route: "/app/bills/", ready: () => page.getByRole("heading", { level: 1, name: "บิลทั้งหมดของคุณ" }) },
      { route: "/app/calendar/", ready: () => page.locator("#pulse-calendar-title") },
      { route: "/app/account/", ready: () => page.getByRole("heading", { level: 1, name: "บัญชีและการแจ้งเตือน" }) },
    ];
    await mockAppWithLocale(page, { signedIn: true, accountLocale: "th" });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      for (const { route, ready } of signedInRoutes) {
        await page.goto(route);
        await expect(page.locator("html")).toHaveAttribute("lang", "th");
        await expect(ready()).toBeVisible();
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

  test("landing header fits on one row at 375 px with 44 px touch targets and no overflow in TH and EN", async ({
    page,
  }) => {
    await mockAppWithLocale(page, { signedIn: false });
    await page.setViewportSize({ width: 375, height: 812 });

    for (const loc of ["th", "en"] as const) {
      await page.addInitScript((l) => {
        window.localStorage.setItem("whatsubb.locale", l);
      }, loc);
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("lang", loc);

      const metrics = await page.evaluate(() => {
        const inner = document.querySelector(".pulse-landing .pulse-header-inner")!;
        const brand = document.querySelector(".pulse-landing .pulse-brand")!;
        const actions = document.querySelector(".pulse-landing .pulse-landing-nav-actions")!;
        const controls = Array.from(inner.querySelectorAll("a, button"))
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 || r.height > 0;
          })
          .map((el) => {
            const r = el.getBoundingClientRect();
            return {
              text: (el.textContent ?? "").trim(),
              top: Math.round(r.top),
              bottom: Math.round(r.bottom),
              height: Math.round(r.height),
              right: Math.round(r.right),
            };
          });
        return {
          scrollWidth: document.documentElement.scrollWidth,
          headerHeight: Math.round(inner.getBoundingClientRect().height),
          brandTop: Math.round(brand.getBoundingClientRect().top),
          actionsTop: Math.round(actions.getBoundingClientRect().top),
          controls,
        };
      });

      expect(metrics.scrollWidth, `overflow in ${loc}`).toBeLessThanOrEqual(375);
      // Brand and actions sit on the same single row
      expect(Math.abs(metrics.brandTop - metrics.actionsTop), `single row in ${loc}`).toBeLessThanOrEqual(8);
      expect(metrics.headerHeight, `single row height in ${loc}`).toBeLessThanOrEqual(68);
      for (const ctrl of metrics.controls) {
        expect(ctrl.height, `44px target for ${ctrl.text} (${loc})`).toBeGreaterThanOrEqual(44);
        expect(ctrl.right, `no right clip for ${ctrl.text} (${loc})`).toBeLessThanOrEqual(375);
      }
    }
  });

  test("auth endpoints retry cleanly without locale when an older API rejects unknown fields with 400", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("whatsubb.locale", "th");
    });
    await mockAppWithLocale(page, { signedIn: false });

    const seen: Record<string, Array<Record<string, unknown>>> = {
      signup: [],
      resend: [],
      forgot: [],
    };
    const simulateOldApi = (bucket: keyof typeof seen) => async (route: Parameters<Parameters<Page["route"]>[1]>[0]) => {
      const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
      seen[bucket].push(body);
      if ("locale" in body) {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ statusCode: 400, message: "Bad Request" }),
        });
        return;
      }
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({ accepted: true }),
      });
    };

    await page.route("**/api/v1/auth/signup", simulateOldApi("signup"));
    await page.route("**/api/v1/auth/resend-verification", simulateOldApi("resend"));
    await page.route("**/api/v1/auth/forgot-password", simulateOldApi("forgot"));

    const auth = page.getByRole("main");

    // 1. Signup retries without locale and advances to email verification
    await page.goto("/login/?mode=signup");
    await expect(page.locator("html")).toHaveAttribute("lang", "th");
    await expect(auth.getByRole("heading", { level: 1, name: "สร้างบัญชีของคุณ" })).toBeVisible();
    await auth.getByLabel("ชื่อที่แสดง").fill("Ploy");
    await auth.getByLabel("อีเมล").fill("ploy.compat@example.test");
    await auth.getByLabel("รหัสผ่าน", { exact: true }).fill("StrongPass123");
    await auth.getByRole("checkbox").check();
    await auth.getByRole("button", { name: "สร้างบัญชีใหม่" }).click();

    await expect(auth.getByRole("heading", { name: "ยืนยันอีเมลของคุณ" })).toBeVisible();
    expect(seen.signup.map((b) => "locale" in b)).toEqual([true, false]);

    // 2. Resend verification retries without locale
    await auth.getByRole("button", { name: "ส่งรหัสอีกครั้ง" }).click();
    await expect(auth.getByRole("status").filter({ hasText: "ส่งรหัส 6 หลักใหม่" })).toBeVisible();
    expect(seen.resend.map((b) => "locale" in b)).toEqual([true, false]);

    // 3. Forgot password retries without locale
    await page.goto("/login/?mode=forgot");
    await expect(auth.getByRole("heading", { level: 1, name: "ตั้งรหัสผ่านใหม่" })).toBeVisible();
    await auth.getByLabel("อีเมล").fill("ploy.compat@example.test");
    await auth.getByRole("button", { name: "ส่งรหัส 6 หลัก" }).click();
    await expect(auth.getByRole("status").filter({ hasText: "ส่งรหัส 6 หลักไปแล้ว" })).toBeVisible();
    expect(seen.forgot.map((b) => "locale" in b)).toEqual([true, false]);
  });

  test("Feed in Thai sends X-WhatSubb-Locale, labels English source articles, and hides the label on Thai-generated cards", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("whatsubb.locale", "th");
    });
    await mockAppWithLocale(page, { signedIn: true, accountLocale: "th" });

    const seenHeaders: string[] = [];
    const offerItem = {
      id: "offer-11111111-1111-4111-8111-111111111111",
      type: "offer",
      category: "deals",
      service: { key: "netflix", name: "Netflix", logo: "si:netflix" },
      headline: "AIS PLAY + Netflix Standard bundle",
      summary: "Bundle Netflix Standard with your AIS mobile plan.",
      date: { kind: "until", value: "2027-03-31" },
      why: "คุณติดตาม Netflix",
      match: "eligible",
      status: "active",
      stale: false,
      sample: false,
      saved: false,
      hidden: false,
      billId: "10000000-0000-4000-8000-000000000001",
      conditions: ["ลูกค้า AIS"],
      question: null,
    };
    const whatIfItem = {
      id: "whatif-10000000-0000-4000-8000-000000000001",
      type: "what_if",
      category: "insights",
      service: { key: "netflix", name: "Netflix", logo: "si:netflix" },
      headline: "ถ้าเปลี่ยนแพ็กเกจ Netflix จะต่างกันแค่ไหน?",
      summary: "เปรียบเทียบระหว่างใช้แพ็กเกจเดิม เปลี่ยนแพ็กเกจ หรือไม่ต่ออายุ บิลจริงของคุณจะไม่เปลี่ยนแปลง",
      date: { kind: "due", value: "2027-01-12" },
      why: "นี่คือบิลสมาชิกที่ใกล้ถึงรอบต่ออายุถัดไปของคุณ",
      match: null,
      status: null,
      stale: false,
      sample: false,
      saved: false,
      hidden: false,
      billId: "10000000-0000-4000-8000-000000000001",
      conditions: [],
      question: null,
    };

    await page.route("**/api/v1/feed?*", async (route) => {
      seenHeaders.push(route.request().headers()["x-whatsubb-locale"] ?? "");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          tab: "for_you",
          fallback: null,
          items: [offerItem, whatIfItem],
          nextCursor: null,
          lastCheckedAt: "2026-12-26T06:00:00Z",
          stale: false,
          market: { key: "TH", name: "ประเทศไทย", covered: true },
          estimatedSavings: null,
        }),
      });
    });

    await page.route("**/api/v1/feed/items/*", async (route) => {
      seenHeaders.push(route.request().headers()["x-whatsubb-locale"] ?? "");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...offerItem,
          whatChanged: "Save 70 THB per month when bundled with your mobile plan.",
          affectedPlans: ["Standard"],
          publishedOn: "2026-12-10",
          effectiveOn: "2026-12-15",
          source: { name: "AIS Official", url: "https://example.test/offer", kind: "partner" },
          lastCheckedAt: "2026-12-26T06:00:00Z",
          benefits: null,
          offer: null,
          comparison: null,
          increase: null,
          impact: "ประหยัดได้ประมาณ 70.00 บาท ต่อเดือน",
          bill: { id: "10000000-0000-4000-8000-000000000001", name: "Netflix", plan: "Standard" },
          questions: [],
          reasons: [],
          planOptions: ["Standard"],
        }),
      });
    });

    await page.goto("/app/feed/");
    await expect(page.locator("html")).toHaveAttribute("lang", "th");
    // Scope list assertions to .pulse-feed-list and individual cards
    const list = page.locator(".pulse-feed-list");
    await expect(list.getByRole("heading", { level: 1, name: "ฟีด" })).toBeVisible();
    await expect(list.getByRole("article")).toHaveCount(2);
    const offerCard = list.getByRole("article", { name: "AIS PLAY + Netflix Standard bundle", exact: true });
    const whatIfCard = list.getByRole("article", { name: "ถ้าเปลี่ยนแพ็กเกจ Netflix จะต่างกันแค่ไหน?", exact: true });
    await expect(offerCard).toBeVisible();
    await expect(offerCard.getByText("เนื้อหาต้นฉบับภาษาอังกฤษ")).toBeVisible();
    await expect(whatIfCard).toBeVisible();
    await expect(whatIfCard.getByText("เนื้อหาต้นฉบับภาษาอังกฤษ")).toHaveCount(0);
    await expect(list.getByText("เนื้อหาต้นฉบับภาษาอังกฤษ")).toHaveCount(1);

    // Open Feed detail, wait for the detail heading first, then scope assertions to the detail view
    // (FeedList stays mounted with [hidden] behind FeedDetailView to preserve scroll position).
    await offerCard.getByRole("button", { name: "เทียบแพ็กเกจ" }).click();
    const detail = page.locator(".pulse-feed-screen");
    await expect(
      detail.getByRole("heading", { level: 1, name: "AIS PLAY + Netflix Standard bundle" }),
    ).toBeVisible();
    await expect(detail.getByText("เนื้อหาต้นฉบับภาษาอังกฤษ")).toBeVisible();
    await expect(detail.getByText("ประหยัดได้ประมาณ 70.00 บาท ต่อเดือน")).toBeVisible();
    expect(seenHeaders.length).toBeGreaterThanOrEqual(2);
    expect(seenHeaders.every((h) => h === "th")).toBe(true);
  });
});
