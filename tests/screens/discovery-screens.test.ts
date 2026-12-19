// Temporary: captures screenshots of the discovery flow on a real local stack (API + PostgreSQL + static web).
// Every email here is synthetic and served by FixtureGmailClient. Nothing is fetched from Google.
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, expect, type Browser, type Page } from "@playwright/test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { afterAll, beforeAll, it } from "vitest";
import { createApi } from "../../apps/api/src/api";
import { DiscoveryService } from "../../apps/api/src/discovery/discovery-service";
import { FixtureGmailClient, type FixtureMessage } from "../../apps/api/src/discovery/gmail";

const origin = "http://127.0.0.1:4198";
const inbox = new Map<string, string>();
const gmail = new FixtureGmailClient();
gmail.emailAddress = "ploy@example.test";
let db: StartedPostgreSqlContainer, pool: Pool, app: NestExpressApplication, browser: Browser;
const out = resolve("screens");
let history = 100;

function mail(id: string, merchant: string, paidOn: string, amount: string, extra: string[] = []): FixtureMessage {
  history += 1;
  return {
    id,
    historyId: history,
    from: `${merchant} <billing@${merchant.toLowerCase()}.example>`,
    subject: `Your ${merchant} receipt`,
    receivedAt: `${paidOn}T02:00:00Z`,
    text: ["Payment received", `Service: ${merchant}`, "Account: ploy@example.test", `Invoice No: ${id.toUpperCase()}`,
      `Payment date: ${paidOn}`, ...extra, `Total: THB ${amount}`].join("\n"),
  };
}

beforeAll(async () => {
  mkdirSync(out, { recursive: true });
  db = await new PostgreSqlContainer("postgres:16-alpine").start();
  await runner({ databaseUrl: db.getConnectionUri(), dir: resolve("apps/api/db/migrations"), migrationsTable: "pgmigrations", direction: "up", log: () => {} });
  pool = new Pool({ connectionString: db.getConnectionUri() });
  app = await createApi({
    pool,
    origin,
    sendCode: async (email, code) => { inbox.set(email, code); },
    discovery: { gmailClient: gmail, tokenEncryptionKey: Buffer.alloc(32, 9).toString("base64") },
  }, true);
  await app.listen(4198, "127.0.0.1");
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  await app?.close();
  await pool?.end();
  await db?.stop();
});

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/${name}.png` });
}

async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); } catch (error) { console.log(`STEP FAILED ${name}: ${(error as Error).message.split("\n")[0]}`); }
}

it("captures the discovery screens", async () => {
  const now = new Date();
  const d = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86400000).toISOString().slice(0, 10);
  gmail.messages = [
    mail("sbx-1", "StreamBox", d(65), "149.00", ["Billing cycle: Monthly"]),
    mail("sbx-2", "StreamBox", d(35), "149.00", ["Billing cycle: Monthly"]),
    mail("sbx-3", "StreamBox", d(5), "149.00", ["Billing cycle: Monthly"]),
    mail("mh-1", "MusicHub", d(12), "129.00", ["Billing cycle: Monthly"]),
    mail("cd-1", "CloudDrive", d(20), "990.00", ["Billing cycle: Annual"]),
    mail("news-1", "NewsDaily", d(8), "59.00"),
    { id: "promo-1", historyId: ++history, from: "Deals <deals@shop.example>", subject: "50% off this week only", receivedAt: `${d(3)}T02:00:00Z`, text: "Special offer! Save 50% on premium. Upgrade now." },
  ];

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(origin + "/login/?mode=signup");
  await page.getByLabel("Display name").fill("Ploy");
  await page.getByLabel("Email address").fill("ploy@example.test");
  await page.getByLabel("Password", { exact: true }).fill("correct-horse-battery");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByLabel("6-digit verification code")).toBeVisible();
  await expect.poll(() => inbox.get("ploy@example.test")).toBeTruthy();
  await page.getByLabel("6-digit verification code").fill(inbox.get("ploy@example.test")!);
  await page.getByRole("button", { name: "Verify and sign in" }).click();
  await expect(page).toHaveURL(origin + "/app/");

  // A bill tracked by hand, so Link Existing has something to offer.
  await step("manual bill", async () => {
    await page.getByRole("button", { name: "Add bill" }).first().click();
    await page.getByLabel("Bill name").fill("Netflix");
    await page.getByLabel("Amount per bill").fill("419");
    await page.getByLabel("Next billing date").fill(d(-12));
    await page.getByRole("button", { name: "Save bill" }).click();
    await expect(page.getByLabel("Bill name")).toHaveCount(0);
  });

  // Connect the synthetic mailbox through the real API, as the OAuth callback would.
  const start = await (await page.request.post(origin + "/api/v1/email-accounts/gmail/connect", { data: { rangeDays: 90 }, headers: { origin } })).json();
  const state = new URL(start.authorizationUrl).searchParams.get("state")!;
  await page.goto(`${origin}/api/v1/email-accounts/gmail/callback?state=${encodeURIComponent(state)}&code=ok`);
  await app.get(DiscoveryService).drain();

  await step("account email sync", async () => {
    await page.goto(origin + "/app/account/#email-sync");
    await page.getByRole("region", { name: "Find subscriptions in Gmail" }).scrollIntoViewIfNeeded();
    await shot(page, "05-desktop-account-gmail-sync");
  });

  await step("dashboard", async () => {
    await page.goto(origin + "/app/");
    await expect(page.getByTestId("pending-badge")).toBeVisible();
    await shot(page, "01-desktop-dashboard-banner-and-bell");
  });

  const center = page.getByRole("dialog", { name: "Notification Center" });
  await step("pending tab", async () => {
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await expect(center.getByRole("list", { name: "Subscriptions to review" })).toBeVisible();
    await shot(page, "02-desktop-pending-review");
  });

  await step("bulk summary", async () => {
    const boxes = center.getByRole("checkbox");
    if (await boxes.count() >= 2) {
      await boxes.nth(0).check();
      await boxes.nth(1).check();
      await center.getByRole("button", { name: /Confirm selected/ }).click();
      await shot(page, "03-desktop-bulk-summary");
      await center.getByRole("button", { name: "Back" }).click();
      await boxes.nth(0).uncheck();
      await boxes.nth(1).uncheck();
    }
  });

  await step("card", async () => {
    await center.getByRole("button", { name: /StreamBox/ }).click();
    await shot(page, "04-desktop-review-card-streambox");
  });

  await step("link existing", async () => {
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await center.getByRole("button", { name: /NewsDaily/ }).click();
    await shot(page, "06-desktop-review-card-missing-details");
    const link = center.getByRole("button", { name: "Link Existing" });
    if (await link.count()) {
      await link.click();
      await shot(page, "07-desktop-link-existing");
    }
  });

  await step("confirm", async () => {
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await center.getByRole("button", { name: /MusicHub/ }).click();
    await center.getByRole("button", { name: /^Confirm/ }).first().click();
    await page.waitForTimeout(800);
    await shot(page, "08-desktop-after-confirm");
  });

  await step("notifications tab", async () => {
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await center.getByRole("tab", { name: "Notifications" }).click();
    await shot(page, "09-desktop-notifications-tab");
  });

  // Mobile, same account.
  const cookies = await ctx.cookies();
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await mctx.addCookies(cookies);
  const m = await mctx.newPage();
  await step("mobile dashboard", async () => {
    await m.goto(origin + "/app/");
    await expect(m.getByTestId("pending-badge")).toBeVisible();
    await shot(m, "10-mobile-dashboard");
  });
  await step("mobile pending", async () => {
    await m.getByRole("button", { name: /^Notifications/ }).click();
    await shot(m, "11-mobile-pending-review");
    await m.getByRole("dialog", { name: "Notification Center" }).getByRole("button", { name: /StreamBox/ }).click();
    await shot(m, "12-mobile-review-card");
  });
  await mctx.close();
  await ctx.close();
});
