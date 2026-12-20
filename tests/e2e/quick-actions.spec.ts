import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { mockApp } from "./app-fixtures";

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Home Screen shortcuts are a phone feature");
});

test.describe("Home Screen quick actions", () => {
  test("the manifest keeps the app identity and lists four shortcuts inside the app", async ({ page }) => {
    const manifest = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8"));
    expect(manifest).toMatchObject({
      name: "WhatSubb",
      short_name: "WhatSubb",
      start_url: "/app/",
      display: "standalone",
      background_color: "#F5F7F4",
      theme_color: "#0D140E",
    });
    expect(manifest.icons.map((icon: { src: string }) => icon.src)).toEqual(["/icon-192.png", "/icon-512.png"]);
    expect(manifest.shortcuts.map((s: { name: string; url: string }) => [s.name, s.url])).toEqual([
      ["Add subscription", "/app/?action=add"],
      ["Scan receipt", "/app/?action=scan"],
      ["Upcoming bills", "/app/calendar/"],
      ["Pending review", "/app/?action=review"],
    ]);
    for (const shortcut of manifest.shortcuts) expect(shortcut.url.startsWith("/app/")).toBe(true);
    // The served file is the same one
    const served = await page.request.get("/manifest.webmanifest");
    expect(served.ok()).toBe(true);
    expect(JSON.parse(await served.text()).shortcuts).toHaveLength(4);
  });

  test("Add opens the chooser once; refresh and Back never reopen it", async ({ page }) => {
    const state = await mockApp(page);
    await page.goto("/app/bills/");
    await page.goto("/app/?action=add&ref=homescreen#top");
    await expect(page.getByRole("dialog", { name: "Add a bill" })).toBeVisible();
    await expect(page).toHaveURL(/\/app\/\?ref=homescreen#top$/);
    expect(state.writes).toEqual([]);
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(page.getByRole("region", { name: "Monthly average" }).or(page.getByRole("button", { name: "Add your first bill" }))).toBeVisible();
    await page.waitForTimeout(800);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/app\/bills\/$/);
    await page.goForward();
    await page.waitForTimeout(800);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("Scan goes straight to the scan step without opening the camera or uploading", async ({ page }) => {
    const state = await mockApp(page);
    await page.goto("/app/?action=scan");
    const scan = page.getByRole("dialog", { name: "Scan receipt" });
    await expect(scan.getByRole("button", { name: "Upload a file" })).toBeVisible();
    await expect(page).toHaveURL(/\/app\/$/);
    expect(state.writes).toEqual([]);
  });

  test("Pending review opens the Pending Review tab; unknown actions are ignored", async ({ page }) => {
    await mockApp(page);
    await page.goto("/app/?action=review");
    const center = page.getByRole("dialog", { name: "Notification Center" });
    await expect(center).toBeVisible();
    await expect(center.getByRole("tab", { name: /Pending Review/ })).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/\/app\/$/);

    await page.goto("/app/?action=delete-everything");
    await page.waitForTimeout(800);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(/\/app\/$/);
  });

  test("Upcoming bills opens the calendar", async ({ page }) => {
    await mockApp(page);
    await page.goto("/app/calendar/");
    await expect(page.getByRole("heading", { name: "Bill calendar" })).toBeVisible();
  });

  test("signed out, a shortcut keeps its destination through sign-in and then runs once", async ({ page }) => {
    const state = await mockApp(page, { signedIn: false });
    await page.goto("/app/?action=scan");
    await expect(page).toHaveURL(/\/login\/\?next=%2Fapp%2F%3Faction%3Dscan$/);
    await page.getByLabel("Email address").fill("ploy@example.test");
    await page.getByLabel("Password", { exact: true }).fill("synthetic-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Scan receipt" })).toBeVisible();
    await expect(page).toHaveURL(/\/app\/$/);
    expect(state.writes).toEqual(["POST /api/v1/auth/login"]);
  });

  test("an unsafe next address is ignored after sign-in", async ({ page }) => {
    await mockApp(page, { signedIn: false });
    await page.goto("/login/?next=https%3A%2F%2Fevil.example%2Fapp%2F");
    await page.getByLabel("Email address").fill("ploy@example.test");
    await page.getByLabel("Password", { exact: true }).fill("synthetic-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/app\/$/);
  });

  test("a shortcut never competes with the install guide", async ({ page, context }) => {
    // Turn the guide back on for this test only
    await context.addInitScript(() => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.removeItem("whatsubb.installGuide.v1");
        sessionStorage.setItem("seeded", "1");
      }
    });
    await mockApp(page);
    await page.goto("/app/?action=add");
    await expect(page.getByRole("dialog", { name: "Add a bill" })).toBeVisible();
    await page.waitForTimeout(3500);
    await expect(page.getByRole("dialog", { name: /Home Screen|Install/ })).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Add a bill" })).toBeVisible();
  });
});
