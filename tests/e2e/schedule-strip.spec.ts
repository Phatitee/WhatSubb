import { expect, test, type Locator, type Page } from "@playwright/test";
import { bill, mockApp } from "./app-fixtures";

// The clock is fixed to Sunday 20 December 2026, noon in Bangkok. Every expected date below is
// written out by hand from a calendar.
test.use({ timezoneId: "Asia/Bangkok" });

const SUNDAY_NOON = new Date("2026-12-20T12:00:00+07:00");

function schedule(page: Page) {
  return page.getByRole("region", { name: "Upcoming schedule" });
}

function strip(page: Page) {
  return schedule(page).getByRole("group", { name: "Week days" });
}

/** Chip labels left to right, without the bill count. */
async function visibleDates(page: Page): Promise<string[]> {
  const labels = await strip(page)
    .getByRole("button")
    .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? ""));
  return labels.map((label) => label.split(",")[0]);
}

async function todayChips(page: Page): Promise<string[]> {
  return strip(page)
    .locator('[data-today="true"]')
    .evaluateAll((els) => els.map((el) => (el.getAttribute("aria-label") ?? "").split(",")[0]));
}

async function currentDateChips(page: Page): Promise<string[]> {
  return strip(page)
    .locator('[aria-current="date"]')
    .evaluateAll((els) => els.map((el) => (el.getAttribute("aria-label") ?? "").split(",")[0]));
}

const dec = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${from + i} December 2026`);

async function openSchedule(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockApp(page, {
    bills: [bill(1, "StreamBox", 14900, "2026-12-21"), bill(2, "MusicHub", 12900, "2026-12-27")],
  });
  await page.goto("/app/");
  await expect(strip(page).getByRole("button")).toHaveCount(7);
}

async function heading(page: Page): Promise<{ visible: string; spoken: string }> {
  const h2 = schedule(page).getByRole("heading", { level: 2 }).first();
  return {
    visible: (await h2.locator('[aria-hidden="true"]').textContent()) ?? "",
    spoken: (await h2.locator(".pulse-sr-only").textContent()) ?? "",
  };
}

test.describe("Schedule strip centred on today", () => {
  test("opens on 17–23 Dec with Sunday 20 in slot 4 as the only black and lime card", async ({ page }) => {
    await page.clock.setFixedTime(SUNDAY_NOON);
    await openSchedule(page);
    expect(await visibleDates(page)).toEqual(dec(17, 23));
    const chips = strip(page).getByRole("button");
    await expect(chips.nth(3)).toHaveAttribute("aria-current", "date");
    expect(await todayChips(page)).toEqual(["20 December 2026"]);
    expect(await currentDateChips(page)).toEqual(["20 December 2026"]);
    const colors = await chips.nth(3).evaluate((el) => ({
      card: getComputedStyle(el).backgroundColor,
      number: getComputedStyle(el.querySelector(".pulse-day-num")!).color,
    }));
    expect(colors).toEqual({ card: "rgb(13, 20, 14)", number: "rgb(198, 255, 61)" });
    expect(await heading(page)).toEqual({
      visible: "This week",
      spoken: "This week, 17 December 2026 to 23 December 2026",
    });
  });

  test("Next, Previous and Today move the whole strip by seven days and only today keeps its style", async ({ page }) => {
    await page.clock.setFixedTime(SUNDAY_NOON);
    await openSchedule(page);
    const next = schedule(page).getByRole("button", { name: "Next week" });
    const previous = schedule(page).getByRole("button", { name: "Previous week" });
    const today = schedule(page).getByRole("button", { name: "Today", exact: true });

    await next.click();
    expect(await visibleDates(page)).toEqual(dec(24, 30));
    expect(await todayChips(page)).toEqual([]);
    expect(await currentDateChips(page)).toEqual([]);
    // Sun 27 sits in slot 4 of this range and must not look like today.
    const sunday27 = strip(page).getByRole("button").nth(3);
    await expect(sunday27).toHaveAttribute("aria-label", /^27 December 2026/);
    expect(await sunday27.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgb(13, 20, 14)");
    expect(await heading(page)).toEqual({ visible: "24–30 Dec", spoken: "24 December 2026 to 30 December 2026" });

    await next.click();
    expect(await visibleDates(page)).toEqual([
      "31 December 2026", "1 January 2027", "2 January 2027", "3 January 2027",
      "4 January 2027", "5 January 2027", "6 January 2027",
    ]);
    expect(await todayChips(page)).toEqual([]);
    expect(await heading(page)).toEqual({ visible: "31 Dec–6 Jan", spoken: "31 December 2026 to 6 January 2027" });

    await today.click();
    expect(await visibleDates(page)).toEqual(dec(17, 23));
    expect(await todayChips(page)).toEqual(["20 December 2026"]);

    await previous.click();
    expect(await visibleDates(page)).toEqual(dec(10, 16));
    expect(await todayChips(page)).toEqual([]);
    expect(await currentDateChips(page)).toEqual([]);
    await previous.click();
    expect(await visibleDates(page)).toEqual(dec(3, 9));

    await today.click();
    expect(await visibleDates(page)).toEqual(dec(17, 23));
    await expect(strip(page).getByRole("button").nth(3)).toHaveAttribute("aria-current", "date");
  });

  test("selecting 21 Dec keeps the existing filter and gives only 20 Dec today's style", async ({ page }) => {
    await page.clock.setFixedTime(SUNDAY_NOON);
    await openSchedule(page);
    const monday = strip(page).getByRole("button", { name: /^21 December 2026/ });
    await monday.click();
    await expect(monday).toHaveAttribute("aria-pressed", "true");
    await expect(monday).toHaveAttribute("data-selected", "true");
    await expect(schedule(page)).toContainText("Showing 21 December 2026");
    await expect(schedule(page).getByRole("button", { name: /^View StreamBox/ })).toBeVisible();
    expect(await todayChips(page)).toEqual(["20 December 2026"]);
    expect(await currentDateChips(page)).toEqual(["20 December 2026"]);
    expect(await monday.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgb(13, 20, 14)");
    // Tapping again clears the pick, as before.
    await monday.click();
    await expect(schedule(page)).not.toContainText("Showing 21 December 2026");
  });

  test("rolls over to the next day after local midnight in Bangkok", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-12-20T23:59:30+07:00") });
    await openSchedule(page);
    expect(await todayChips(page)).toEqual(["20 December 2026"]);
    await page.clock.runFor(61_000);
    await expect.poll(() => todayChips(page)).toEqual(["21 December 2026"]);
    expect(await visibleDates(page)).toEqual(dec(18, 24));
    await expect(strip(page).getByRole("button").nth(3)).toHaveAttribute("aria-current", "date");
  });

  test("recalculates today when the app comes back after a long pause", async ({ page }) => {
    await page.clock.install({ time: SUNDAY_NOON });
    await openSchedule(page);
    await page.clock.setSystemTime(new Date("2026-12-23T08:00:00+07:00"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(() => todayChips(page)).toEqual(["23 December 2026"]);
    expect(await visibleDates(page)).toEqual(dec(20, 26));
  });
});

type Geometry = Record<string, number>;

async function headerGeometry(page: Page): Promise<Geometry> {
  const region = schedule(page);
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  const head = await box(region.locator(".pulse-schedule-head"));
  const prev = await box(region.getByRole("button", { name: "Previous week" }));
  const today = await box(region.getByRole("button", { name: "Today", exact: true }));
  const next = await box(region.getByRole("button", { name: "Next week" }));
  const calendar = await box(region.getByRole("link", { name: "Open full calendar" }));
  const stripBox = await box(strip(page));
  return {
    headHeight: Math.round(head.height),
    prevX: Math.round(prev.x),
    prevY: Math.round(prev.y),
    todayX: Math.round(today.x),
    nextX: Math.round(next.x),
    calendarX: Math.round(calendar.x),
    calendarY: Math.round(calendar.y),
    calendarRight: Math.round(calendar.x + calendar.width),
    stripTop: Math.round(stripBox.y),
  };
}

for (const width of [320, 375, 393, 430, 1280]) {
  test(`header controls stay on one row and in place at ${width}px`, async ({ page }) => {
    await page.clock.setFixedTime(SUNDAY_NOON);
    await page.setViewportSize({ width, height: 800 });
    await openSchedule(page);
    const region = schedule(page);
    const before = await headerGeometry(page);
    // One row: the controls and the heading share a line, and nothing passes the edge.
    expect(Math.abs(before.prevY - before.calendarY)).toBeLessThanOrEqual(8);
    expect(before.calendarRight).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const headingBox = (await region.getByRole("heading", { level: 2 }).first().boundingBox())!;
    expect(Math.abs(headingBox.y + headingBox.height / 2 - (before.prevY + 20))).toBeLessThanOrEqual(12);

    const steps: [string, string][] = [
      ["Next week", "24–30 Dec"],
      ["Next week", "31 Dec–6 Jan"],
      ["Previous week", "24–30 Dec"],
      ["Previous week", "This week"],
      ["Previous week", "10–16 Dec"],
      ["Today", "This week"],
    ];
    for (const [name, label] of steps) {
      await region.getByRole("button", { name, exact: true }).click();
      expect((await heading(page)).visible).toBe(label);
      expect(await headerGeometry(page)).toEqual(before);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
  });
}
