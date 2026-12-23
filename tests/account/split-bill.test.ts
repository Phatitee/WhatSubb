import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect as browserExpect, type Browser } from "@playwright/test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { NestExpressApplication } from "@nestjs/platform-express";
import jsQR from "jsqr";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { PNG } from "pngjs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../apps/api/src/api";
import { todayInTimeZone } from "../../apps/api/src/reminders";
import { addDaysIso } from "../../lib/cycles";
import { promptPayPayload } from "../../lib/promptpay";

// Plan 21: splitting a bill in a real browser against the real API and PostgreSQL. Synthetic data.
const origin = "http://127.0.0.1:4198";
const inbox = new Map<string, string>();
let db: StartedPostgreSqlContainer, pool: Pool, app: NestExpressApplication, browser: Browser;

beforeAll(async () => {
  db = await new PostgreSqlContainer("postgres:16-alpine").start();
  const databaseUrl = db.getConnectionUri();
  await runner({ databaseUrl, dir: resolve("apps/api/db/migrations"), migrationsTable: "pgmigrations", direction: "up", log: () => {} });
  pool = new Pool({ connectionString: databaseUrl });
  app = await createApi(
    {
      pool,
      origin,
      sendCode: async (email, code) => {
        inbox.set(email, code);
      },
      promptPayEncryptionKey: Buffer.alloc(32, 3).toString("base64"),
    },
    true,
  );
  await app.listen(4198, "127.0.0.1");
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await app?.close();
  await pool?.end();
  await db?.stop();
}, 30_000);

it("plan 21: splits a bill, sends a readable QR, and records a payment only when the owner says so", async () => {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, acceptDownloads: true });
  await context.addInitScript(() => {
    localStorage.setItem("whatsubb.installGuide.v1", JSON.stringify({ snoozedUntil: null, optedOut: true, installed: false }));
  });
  const page = await context.newPage();
  try {
    await page.goto(origin + "/login/?mode=signup");
    await page.getByLabel("Display name").fill("Mint");
    await page.getByLabel("Email address").fill("split-owner@example.test");
    await page.getByLabel("Password", { exact: true }).fill("correct-horse");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Create account" }).click();
    await browserExpect(page.getByLabel("6-digit verification code")).toBeVisible();
    await page.getByLabel("6-digit verification code").fill(inbox.get("split-owner@example.test")!);
    await page.getByRole("button", { name: "Verify and sign in" }).click();
    await browserExpect(page).toHaveURL(origin + "/app/");

    const due = addDaysIso(todayInTimeZone(new Date(), "Asia/Bangkok"), 2);
    const created = await page.request.post(origin + "/api/v1/subscriptions", {
      headers: { origin },
      data: { name: "StreamBox", amountInMinorUnits: 41900, currency: "THB", cycle: "monthly", nextBillingDate: due, nextBillingDateSource: "user-confirmed" },
    });
    expect(created.status()).toBe(201);

    await page.goto(origin + "/app/bills/");
    await page.getByRole("button", { name: /StreamBox/ }).first().click();
    const card = page.getByRole("region", { name: "Split with friends" });
    await card.getByRole("button", { name: "Split this bill" }).click();
    for (const [i, name] of ["Nok", "Ploy", "Ton"].entries()) {
      if (i) await page.getByRole("button", { name: "Add friend" }).click();
      await page.getByLabel(`Friend ${i + 1} name`).fill(name);
    }
    await page.getByRole("button", { name: "Save split" }).click();
    const figure = (label: string) => card.locator(".pulse-split-figures div", { hasText: label }).locator("dd");
    await browserExpect(figure("Your share")).toHaveText("฿104.75");
    await browserExpect(figure("Outstanding")).toHaveText("฿314.25");

    await card.getByRole("button", { name: "Show QR for Nok" }).click();
    await page.getByLabel("PromptPay phone number").fill("089-123-4567");
    await page.getByLabel("Name shown beside the QR").fill("Mint");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const qr = page.getByRole("dialog", { name: "QR for Nok" });
    await browserExpect(qr.getByRole("img")).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent("download"), qr.getByRole("link", { name: "Save image" }).click()]);
    const png = PNG.sync.read(await readFile(await download.path()));
    expect(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data).toBe(promptPayPayload({ kind: "phone", id: "0891234567" }, 10475));
    await qr.getByRole("button", { name: "Close" }).click();

    // A fresh load reads the same state from the server: still unpaid, and the number is masked.
    await page.reload();
    await page.getByRole("button", { name: /StreamBox/ }).first().click();
    await browserExpect(figure("Outstanding")).toHaveText("฿314.25");
    await browserExpect(card).toContainText("•••-•••-4567 · Mint");
    await card.getByRole("button", { name: "Mark Nok as paid" }).click();
    await browserExpect(figure("Collected")).toHaveText("฿104.75");
    await browserExpect(figure("Outstanding")).toHaveText("฿209.50");
    // The owner pays the provider the full amount, whatever friends paid back.
    await browserExpect(page.locator(".pulse-detail-price")).toContainText("฿419.00");
    await page.getByRole("button", { name: "Mark as paid", exact: true }).click();
    await browserExpect(page.locator(".pulse-history-row")).toContainText("฿419.00");
    await browserExpect(figure("Collected")).toHaveText("฿104.75");
    const { rows } = await pool.query("SELECT amount_in_minor_units::int AS amount FROM payments");
    expect(rows).toEqual([{ amount: 41900 }]);
  } finally {
    await context.close();
  }
}, 60_000);
