import { expect, test, type Locator, type Page } from "@playwright/test";
import { bill, longSchedule, mockApp } from "./app-fixtures";
import type { FeedItem, FeedItemDetail, FeedPage, FeedPreferences } from "../../lib/feed-view";

// Rows 38–44 of the approved Feed plan (row 37, the dock, is in mobile-dock.spec.ts). Services,
// prices and pages are fictional, and nothing here reaches the web.
const NOW = new Date("2026-12-22T09:00:00+07:00");
const STREAMBOX = { ...bill(1, "Streambox", 45900, "2027-01-05") };

function card(index: number, extra: Partial<FeedItem> = {}): FeedItem {
  return {
    id: `offer-70000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    type: "offer", category: "deals", service: { key: "streambox", name: "Streambox", logo: null },
    headline: `Streambox offer ${index}`, summary: "The same screens and quality at a lower monthly price.",
    date: { kind: "until", value: "2027-01-31" }, why: "You track Streambox.", match: "eligible", status: "active",
    stale: false, sample: false, saved: false, hidden: false, billId: STREAMBOX.id, conditions: [], question: null, ...extra,
  };
}

const INCREASE = card(1, {
  id: "increase-80000000-0000-4000-8000-000000000001", type: "bill_increase", category: "news", headline: "Your Streambox bill increased",
  summary: "You recorded ฿419.00, then ฿459.00. That is ฿40.00 more a month.", date: { kind: "charged", value: "2026-12-05" }, match: null, status: null,
});
const EXPIRED = card(90, { headline: "Streambox December offer", saved: true, status: "expired", date: { kind: "until", value: "2026-12-15" } });

function detailOf(item: FeedItem, extra: Partial<FeedItemDetail> = {}): FeedItemDetail {
  const offer = item.id.startsWith("offer-");
  return {
    ...item, whatChanged: null, affectedPlans: [], publishedOn: null, effectiveOn: null, benefits: null, increase: null,
    source: offer ? { name: "Streambox", url: "https://streambox.example/plans", kind: "official" } : null,
    lastCheckedAt: "2026-12-21T23:05:00.000Z", impact: null, bill: { id: STREAMBOX.id, name: "Streambox", plan: null }, questions: [], reasons: [], planOptions: [],
    offer: offer ? {
      offerType: "direct", plan: "Standard Saver", seller: "Streambox", currency: "THB", ongoingMinor: 39900, period: "monthly", promo: null,
      upfrontMinor: 0, contractMonths: 0, taxIncluded: true, newSubscribersOnly: false, studentOnly: false, provider: null, termsNote: null,
      validFrom: null, validUntil: item.date?.value ?? null, url: item.status === "expired" ? null : "https://streambox.example/plans",
    } : null,
    comparison: offer ? {
      currency: "THB", currentMonthly: 45900, current12Months: 550800, monthlyEquivalent: 39900, monthlyDifference: 6000,
      offer12Months: 478800, difference12Months: 72000, commitmentBeyond12Months: 0, introLabel: null, missing: [],
      items: [{ label: "Streambox", amountInMinorUnits: 45900, currency: "THB" }],
    } : null,
    ...extra,
  };
}

const outcome = (monthly: number, year: number) => ({
  currency: "THB" as const,
  nextBill: monthly ? { date: "2027-01-05", amountInMinorUnits: monthly, overdue: false } : null,
  nextCalendarMonth: { month: "2027-01-01", amountInMinorUnits: monthly },
  next12Months: { from: "2026-12-22", to: "2027-12-21", amountInMinorUnits: year, charges: monthly ? 12 : 0 },
  months: [],
});

type FeedMock = { bills?: ReturnType<typeof bill>[]; items?: FeedItem[]; fallback?: FeedPage["fallback"]; saved?: FeedItem[] };

/** The signed-in app with a Feed that remembers what was saved, hidden and answered. */
async function mockFeed(page: Page, options: FeedMock = {}) {
  await page.clock.setFixedTime(NOW);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const app = await mockApp(page, { bills: options.bills ?? [{ ...STREAMBOX }] });
  const items = options.items ?? [INCREASE, ...Array.from({ length: 11 }, (_, i) => card(i + 2))];
  const state = { failing: false, saved: [...(options.saved ?? [])], hidden: new Set<string>(), plan: null as string | null, previews: [] as unknown[] };
  const preferences: FeedPreferences = {
    country: "TH", mobileProvider: null, internetProvider: null, internetPlan: null, internetMonthlyMinor: null, memberships: [], student: null, priorServices: {}, answered: false,
  };
  await page.route("**/api/v1/feed**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/feed", "");
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    const done = () => route.fulfill({ status: 204 });
    if (state.failing) return json({ error: "unavailable" }, 503);
    if (path === "") {
      const tab = url.searchParams.get("tab");
      const filter = url.searchParams.get("filter");
      const list = tab === "saved" ? state.saved : items.filter((i) => !state.hidden.has(i.id));
      const page_: FeedPage = {
        tab: tab as FeedPage["tab"], fallback: tab === "for_you" ? options.fallback ?? null : null,
        items: list.filter((i) => filter === "all" || i.category === filter).map((i) => ({ ...i, saved: state.saved.some((s) => s.id === i.id) })),
        nextCursor: null, lastCheckedAt: "2026-12-21T23:05:00.000Z", stale: false, market: { key: "TH", name: "Thailand", covered: true }, estimatedSavings: null,
      };
      return json(page_);
    }
    if (path === "/preferences") {
      if (request.method() === "PATCH") Object.assign(preferences, request.postDataJSON(), { answered: true });
      return json({ preferences, options: { countries: [{ key: "TH", name: "Thailand" }], mobile: [{ key: "ais", name: "AIS" }], internet: [{ key: "nimbus", name: "Nimbus Fibre" }], memberships: [] } });
    }
    if (path === "/hidden") { state.hidden.clear(); return done(); }
    if (path.startsWith("/plans/")) { state.plan = (request.postDataJSON() as { planName: string | null }).planName; return done(); }
    if (path === "/scenarios/preview") {
      const body = request.postDataJSON() as { target?: unknown };
      state.previews.push(body);
      const change = { savingsFrom: "2027-01-05", commitmentBeyond12Months: 0, missing: [] };
      return json({
        bill: { id: STREAMBOX.id, name: "Streambox", plan: null, logo: null, currency: "THB" }, offer: null,
        keep: outcome(45900, 550800), stop: { ...outcome(0, 0), ...change, savings12Months: 550800 },
        switch: body.target ? { ...outcome(39900, 478800), ...change, savings12Months: 72000 } : null,
      });
    }
    const [, id, action] = path.match(/^\/items\/([^/]+)(?:\/(saved|hidden))?$/) ?? [];
    const item = [...items, ...state.saved].find((i) => i.id === id);
    if (!item) return json({}, 404);
    const on = request.method() === "PUT";
    if (action === "hidden") { if (on) state.hidden.add(id); else state.hidden.delete(id); return done(); }
    if (action === "saved") { state.saved = on ? [item, ...state.saved.filter((s) => s.id !== id)] : state.saved.filter((s) => s.id !== id); return done(); }
    const saved = state.saved.some((s) => s.id === id);
    return json(detailOf({ ...item, saved }, {
      bill: { id: STREAMBOX.id, name: "Streambox", plan: state.plan },
      ...(item.question === "plan" && !state.plan ? { questions: ["plan"], planOptions: ["Lite", "Standard"] } : { questions: [], question: null }),
      ...(item.type === "bill_increase" ? { increase: { paymentId: "p", oldMinor: 41900, newMinor: 45900, deltaMinor: 4000, currency: "THB", oldDate: "2026-11-05", newDate: "2026-12-05", announcement: null } } : {}),
    }));
  });
  await page.route("**/api/v1/subscriptions/*/payments", (route) => route.fulfill({ json: [
    { id: "p2", subscriptionId: STREAMBOX.id, scheduledDueDate: "2026-12-05", paidOn: "2026-12-05", amountInMinorUnits: 45900, currency: "THB", createdAt: NOW.toISOString() },
    { id: "p1", subscriptionId: STREAMBOX.id, scheduledDueDate: "2026-11-05", paidOn: "2026-11-05", amountInMinorUnits: 41900, currency: "THB", createdAt: NOW.toISOString() },
  ] }));
  return { app, state };
}

const cards = (page: Page) => page.getByRole("article");
const cardNamed = (page: Page, name: string) => page.getByRole("article", { name, exact: true });
const view = (page: Page, name: string) => page.getByRole("group", { name: "Feed view" }).getByRole("button", { name });
const filter = (page: Page, name: string) => page.getByRole("group", { name: "Show" }).getByRole("button", { name });
const switchTo = (page: Page, name: "Week" | "Month") => page.getByRole("navigation", { name: "Schedule view" }).getByRole("link", { name });

test.describe("Week and Month on Schedule", () => {
  test("row 38: Month opens on the chosen day, and Back and Week return to it", async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await mockApp(page, { bills: longSchedule() });
    await page.goto("/app/");
    await expect(switchTo(page, "Week")).toHaveAttribute("aria-current", "page");
    const strip = page.getByRole("group", { name: "Week days" });
    await page.getByRole("button", { name: "Next week" }).click();
    await strip.getByRole("button", { name: /^28 December 2026/ }).click();
    await expect(page).toHaveURL(/\/app\/\?date=2026-12-28$/);

    await switchTo(page, "Month").click();
    await expect(page).toHaveURL(/\/app\/calendar\/\?month=2026-12-01&date=2026-12-28$/);
    await expect(page.getByRole("heading", { name: "28 December 2026" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: /Primary|Mobile navigation/ }).locator('[aria-current="page"]:visible')).toHaveText("Schedule");

    await page.goBack();
    await expect(page).toHaveURL(/\/app\/\?date=2026-12-28$/);
    await expect(strip.getByRole("button", { name: /^28 December 2026/ })).toHaveAttribute("data-selected", "true");

    await switchTo(page, "Month").click();
    await page.locator(".pulse-cal-grid").getByRole("button", { name: /^30 December 2026/ }).click();
    await switchTo(page, "Week").click();
    await expect(page).toHaveURL(/\/app\/\?date=2026-12-30$/);
    await expect(strip.getByRole("button", { name: /^30 December 2026/ })).toHaveAttribute("data-selected", "true");
  });

  test("row 38: the old calendar address, Today and a reload keep working", async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await mockApp(page, { bills: longSchedule() });
    await page.goto("/app/calendar/?month=2027-01-01");
    await expect(page.getByRole("heading", { name: "January 2027", exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\?month=2027-01-01$/);
    await page.getByRole("group", { name: "Calendar navigation" }).getByRole("button", { name: "Today" }).click();
    await expect(page.getByRole("heading", { name: "22 December 2026" })).toBeVisible();
    await page.locator(".pulse-cal-grid").getByRole("button", { name: /^24 December 2026/ }).click();
    await page.reload();
    await expect(page.getByRole("heading", { name: "24 December 2026" })).toBeVisible();
    // An address that is not a real date falls back to today.
    await page.goto("/app/?date=2026-02-31");
    await expect(page.getByRole("group", { name: "Week days" }).getByRole("button", { name: /^22 December 2026/ })).toHaveAttribute("aria-current", "date");
  });
});

test.describe("Feed", () => {
  for (const width of [320, 375, 390, 430]) {
    test(`row 39: only the filter strip scrolls sideways at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockFeed(page, { items: [INCREASE, card(2, { question: "plan", match: "possible_overlap", conditions: ["New members only", "Nimbus Fibre customers (Home 500)", "12-month contract"] })] });
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth);
      await page.goto("/app/feed/");
      await expect(cards(page)).toHaveCount(2);
      expect(await overflow()).toBe(width);
      const wide = await page.evaluate(() => [...document.querySelectorAll("#main *")]
        .filter((el) => el.scrollWidth > el.clientWidth + 1 && ["auto", "scroll"].includes(getComputedStyle(el).overflowX)).map((el) => el.className));
      expect(wide.every((name) => name.includes("pulse-feed-filters"))).toBe(true);
      // Every control is big enough to touch.
      for (const button of await page.locator("#main button:visible").all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(40);
      for (const path of [`?item=${card(2).id}`, `?scenario=${STREAMBOX.id}`, "?settings=1"]) {
        await page.goto("/app/feed/" + path);
        await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("Feed");
        expect(await overflow()).toBe(width);
      }
    });
  }

  test("row 40: Back from an article returns to the same view, filter, place and card", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await mockFeed(page);
    await page.goto("/app/feed/");
    await view(page, "Explore").click();
    await filter(page, "Deals").click();
    await expect(page).toHaveURL(/\?tab=explore&filter=deals$/);
    await expect(cards(page)).toHaveCount(11);
    const open = cardNamed(page, "Streambox offer 9").getByRole("button", { name: "Compare plans" });
    await open.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(400);
    await open.click();
    await expect(page.getByRole("heading", { level: 1, name: "Streambox offer 9" })).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    await page.goBack();
    await expect(page).toHaveURL(/\?tab=explore&filter=deals$/);
    await expect(filter(page, "Deals")).toHaveAttribute("aria-pressed", "true");
    await expect(open).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);

    // So does coming back from another page of the app.
    await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "Bills" }).click();
    await expect(page).toHaveURL(/\/app\/bills\/$/);
    await page.goBack();
    await expect(cards(page)).toHaveCount(11);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
  });

  test("row 41: without bills, public cards show with a quiet way to add one", async ({ page }) => {
    await mockFeed(page, { bills: [], fallback: "no_bills", items: [card(2, { billId: null, why: "Streambox is a service Feed follows in Thailand." })] });
    await page.goto("/app/feed/");
    await expect(cards(page)).toHaveCount(1);
    await page.getByRole("main").getByRole("button", { name: "Add bill" }).click();
    await expect(page.getByRole("button", { name: /^Add manually/ })).toBeVisible();
  });

  test("no matches say when the sources were last checked", async ({ page }) => {
    await mockFeed(page, { fallback: "no_matches", items: [card(2)] });
    await page.goto("/app/feed/");
    await expect(page.getByText(/Nothing new for your bills right now\. Sources last checked 2[12] Dec 2026/)).toBeVisible();
  });

  test("row 42: Saved stays readable when Feed cannot refresh", async ({ page }) => {
    const { state } = await mockFeed(page);
    await page.goto("/app/feed/");
    await page.getByRole("button", { name: "Save: Streambox offer 2", exact: true }).click();
    await view(page, "Saved").click();
    await expect(cards(page)).toHaveCount(1);
    state.failing = true;
    await page.clock.setFixedTime(new Date(NOW.getTime() + 5 * 60_000));
    await page.reload();
    await expect(page.getByRole("alert").filter({ hasText: "Couldn’t refresh Feed" })).toBeVisible();
    await expect(cardNamed(page, "Streambox offer 2")).toBeVisible();
    state.failing = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByText("Couldn’t refresh Feed")).toHaveCount(0);
  });

  test("a first load that fails, or an API without Feed, offers a retry and leaves the app usable", async ({ page }) => {
    const { state } = await mockFeed(page);
    state.failing = true;
    await page.goto("/app/feed/");
    await expect(page.getByText("Couldn’t load Feed. Your bills are not affected.")).toBeVisible();
    state.failing = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(cards(page).first()).toBeVisible();
  });

  test("row 43: an expired saved offer is labelled and its link cannot be used", async ({ page }) => {
    await mockFeed(page, { saved: [EXPIRED] });
    await page.goto("/app/feed/?tab=saved");
    const saved = cardNamed(page, "Streambox December offer");
    await expect(saved.getByText("Expired", { exact: true })).toBeVisible();
    await expect(saved.getByText("Ended 15 December 2026")).toBeVisible();
    await saved.getByRole("button", { name: "Compare plans" }).click();
    await expect(page.getByText(/This offer has ended/)).toBeVisible();
    await expect(page.getByRole("button", { name: "View offer" })).toBeDisabled();
    await expect(page.getByRole("link", { name: /View offer/ })).toHaveCount(0);
  });

  test("row 44: the keyboard opens an article, Escape closes it, and focus returns to the card", async ({ page }) => {
    await mockFeed(page);
    await page.goto("/app/feed/");
    const open = cardNamed(page, "Your Streambox bill increased").getByRole("button", { name: "View history" });
    await filter(page, "Tips").focus();
    await page.keyboard.press("Tab");
    await expect(open).toBeFocused();
    const ring = await open.evaluate((el) => getComputedStyle(el).outlineStyle + getComputedStyle(el).outlineWidth);
    expect(ring).not.toMatch(/^none|0px$/);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: "Your Streambox bill increased" })).toBeFocused();
    await expect(page.getByText("+฿40.00")).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "฿419.00" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(open).toBeFocused();
    await expect(page).toHaveURL(/\/app\/feed\/$/);
  });

  test("Save, Hide with Undo and Why work from the card", async ({ page }) => {
    const { state } = await mockFeed(page);
    await page.goto("/app/feed/");
    const first = cardNamed(page, "Streambox offer 2");
    await first.getByRole("button", { name: "Why am I seeing this?" }).click();
    await expect(first.getByText(/^You track Streambox\./)).toBeVisible();
    await first.getByRole("button", { name: /^Hide/ }).click();
    const undo = page.getByRole("button", { name: "Undo" });
    await expect(undo).toBeFocused();
    await expect.poll(() => state.hidden.size).toBe(1);
    await undo.click();
    await expect(first).toBeVisible();
    await expect.poll(() => state.hidden.size).toBe(0);
  });

  test("confirming a plan asks once, saves it apart from the bill and lets it be cleared", async ({ page }) => {
    const { app, state } = await mockFeed(page, { items: [card(2, { question: "plan" })] });
    await page.goto(`/app/feed/?item=${card(2).id}`);
    await expect(page.getByRole("heading", { name: "Which Streambox plan do you have?" })).toBeVisible();
    await page.getByRole("button", { name: "Standard", exact: true }).click();
    await expect(page.getByText("Your plan: Standard")).toBeVisible();
    expect(state.plan).toBe("Standard");
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Which Streambox plan do you have?" })).toBeVisible();
    expect(app.writes.every((w) => w.includes("/feed/plans/"))).toBe(true);
    const offer = page.getByRole("link", { name: /View offer/ });
    await expect(offer).toHaveAttribute("href", "https://streambox.example/plans");
    await expect(offer).toHaveAttribute("rel", "noopener noreferrer");
  });

  test("What if compares three choices, changes nothing, and offers Edit bill only after a confirmation", async ({ page }) => {
    const { app, state } = await mockFeed(page, { items: [card(2, { id: `whatif-${STREAMBOX.id}`, type: "what_if", category: "insights", match: null, status: null, headline: "What if you changed Streambox?" })] });
    await page.goto("/app/feed/");
    await page.getByRole("button", { name: "Simulate savings" }).click();
    const option = (name: string): Locator => page.getByRole("region", { name, exact: true });
    await expect(option("Keep")).toContainText("฿5,508.00");
    await expect(option("Do not renew")).toContainText("Estimated ฿5,508.00 less over 12 months, from 5 January 2027.");
    await page.getByLabel("New price (THB)").fill("399");
    await page.getByRole("button", { name: "Update preview" }).click();
    await expect(option("Switch")).toContainText("฿4,788.00");
    await expect(option("Switch")).toContainText("Estimated ฿720.00 less");
    expect(state.previews.at(-1)).toEqual({ subscriptionId: STREAMBOX.id, target: { amountInMinorUnits: 39900, period: "monthly" } });

    await expect(page.getByRole("button", { name: "Edit bill" })).toHaveCount(0);
    expect(app.writes.filter((w) => !w.includes("/feed/scenarios/preview"))).toEqual([]);
    await page.getByLabel(/I have changed this plan/).check();
    await page.getByRole("button", { name: "Edit bill" }).click();
    await expect(page.getByLabel("Bill name")).toHaveValue("Streambox");
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page).toHaveURL(/\/app\/feed\/$/);
    expect(app.writes.filter((w) => !w.includes("/feed/scenarios/preview"))).toEqual([]);
  });

  test("Feed settings open from Account, save, and clear", async ({ page }) => {
    await mockFeed(page);
    await page.goto("/app/account/");
    await page.getByRole("link", { name: "Feed settings" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Feed settings" })).toBeVisible();
    await page.getByLabel("Mobile network").selectOption("AIS");
    await page.getByLabel("Are you a student?").selectOption("No");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Feed settings saved.")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Mobile network")).toHaveValue("ais");
    await page.getByRole("button", { name: "Clear answers" }).click();
    await expect(page.getByLabel("Mobile network")).toHaveValue("");
    await expect(page.getByLabel("Are you a student?")).toHaveValue("");
  });
});
