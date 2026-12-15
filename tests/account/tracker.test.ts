import { resolve } from "node:path";
import {
  chromium,
  expect as browserExpect,
  type Browser,
  type Page,
} from "@playwright/test";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { beforeAll, afterAll, it, expect } from "vitest";
import { createApi } from "../../apps/api/src/api";

const origin = "http://127.0.0.1:4197";
const inbox = new Map<string, string>();
let db: StartedPostgreSqlContainer,
  pool: Pool,
  app: NestExpressApplication,
  browser: Browser;
beforeAll(async () => {
  db = await new PostgreSqlContainer("postgres:16-alpine").start();
  const databaseUrl = db.getConnectionUri();
  await runner({
    databaseUrl,
    dir: resolve("apps/api/db/migrations"),
    migrationsTable: "pgmigrations",
    direction: "up",
    log: () => {},
  });
  pool = new Pool({ connectionString: databaseUrl });
  app = await createApi(
    {
      pool,
      origin,
      sendCode: async (email, code) => {
        inbox.set(email, code);
      },
    },
    true,
  );

  await app.listen(4197, "127.0.0.1");
  browser = await chromium.launch();
}, 120000);
afterAll(async () => {
  await browser?.close();
  await app?.close();
  await pool?.end();
  await db?.stop();
}, 30000);
async function login(page: Page, email: string) {
  await page
    .getByRole("button", { name: "เข้าสู่ระบบ", exact: true })
    .click({ timeout: 5000 });
  await page.getByLabel("อีเมล").fill(email);
  await page.getByRole("button", { name: "ส่งรหัส" }).click();
  await browserExpect(page.getByLabel("รหัสจากอีเมล")).toBeVisible();
  await page.getByLabel("รหัสจากอีเมล").fill(inbox.get(email)!);
  await page.getByRole("button", { name: "ยืนยันรหัส" }).click();
  await browserExpect(page.getByText(email, { exact: true })).toBeVisible();
}
it("separates local and account data, synchronizes two sessions and protects stale edits", async () => {
  const a = await browser.newPage(),
    b = await browser.newPage();
  await a.goto(origin + "/tracker/");
  await a.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await a.getByLabel("ชื่อบริการ").fill("Local only");
  await a.getByLabel("ยอดต่อรอบ").fill("99");
  await a.getByRole("button", { name: "บันทึกบริการ" }).click();
  await login(a, "tracker@example.test");
  await browserExpect(a.getByText("Local only", { exact: true })).toHaveCount(
    0,
  );
  await browserExpect(
    a.getByText("เพิ่มบริการแรกเพื่อเริ่มรวมยอดที่จ่ายแต่ละเดือน"),
  ).toBeVisible();
  await a.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await a.getByLabel("ชื่อบริการ").fill("Shared");
  await a.getByLabel("ยอดต่อรอบ").fill("129");
  await a.getByRole("button", { name: "บันทึกบริการ" }).click();
  await browserExpect(
    a.getByRole("button", { name: "แก้ไข Shared" }),
  ).toBeVisible();
  await b.goto(origin + "/tracker/");
  await login(b, "tracker@example.test");
  await b.getByRole("button", { name: "แก้ไข Shared" }).click();
  await b.getByLabel("ยอดต่อรอบ").fill("199");
  await a.getByRole("button", { name: "แก้ไข Shared" }).click();
  await a.getByLabel("ยอดต่อรอบ").fill("159");
  await a.getByRole("button", { name: "บันทึกบริการ" }).click();
  await browserExpect(a.getByLabel("ชื่อบริการ")).toHaveCount(0);
  await b.getByRole("button", { name: "บันทึกบริการ" }).click();
  await browserExpect(b.getByRole("main").getByRole("alert")).toContainText(
    "รายการเปลี่ยน",
  );
  await browserExpect(b.getByLabel("ยอดต่อรอบ")).toHaveValue("199");
  await b.getByRole("button", { name: "โหลดรายการล่าสุด" }).click();
  await browserExpect(b.locator(".billList article")).toContainText("159.00");
  await b.getByRole("button", { name: "แก้ไข Shared" }).click();
  await b.getByLabel("ชื่อบริการ").fill("Updated");
  await b.getByRole("button", { name: "บันทึกบริการ" }).click();
  await browserExpect(b.getByLabel("ชื่อบริการ")).toHaveCount(0);
  await a.reload();
  await browserExpect(
    a.getByRole("button", { name: "แก้ไข Updated" }),
  ).toBeVisible();
  b.once("dialog", (dialog) => dialog.accept());
  await b.getByRole("button", { name: "ลบ Updated" }).click();
  await browserExpect(b.locator(".billList article")).toHaveCount(0);
  await a.reload();
  await browserExpect(
    a.getByText("เพิ่มบริการแรกเพื่อเริ่มรวมยอดที่จ่ายแต่ละเดือน"),
  ).toBeVisible();
  await a.getByRole("button", { name: "ออกจากระบบ" }).click();
  await browserExpect(
    a.getByRole("button", { name: "แก้ไข Local only" }),
  ).toBeVisible();
  expect(
    await b.evaluate(() => localStorage.getItem("whatsubb.bills.v2")),
  ).toBeNull();
}, 60000);
it("shows loading and retry separately from an empty account and clears data after expiry", async () => {
  const page = await browser.newPage();
  await page.goto(origin + "/tracker/");
  let unblock!: () => void;
  const pending = new Promise<void>((done) => {
    unblock = done;
  });
  await page.route(
    "**/api/v1/subscriptions",
    async (route) => {
      await pending;
      await route.fulfill({ status: 503, body: "Unavailable" });
    },
    { times: 1 },
  );
  await login(page, "expiry@example.test");
  await browserExpect(page.getByText("กำลังเปิดรายการที่บันทึกไว้")).toBeVisible();
  unblock();
  await browserExpect(page.getByRole("main").getByRole("alert")).toContainText(
    "โหลดรายการบัญชีไม่สำเร็จ",
  );
  await page.getByRole("button", { name: "ลองโหลดอีกครั้ง" }).click();
  await browserExpect(
    page.getByText("เพิ่มบริการแรกเพื่อเริ่มรวมยอดที่จ่ายแต่ละเดือน"),
  ).toBeVisible();
  await page.getByRole("button", { name: "เพิ่มบริการ" }).click();
  await page.getByLabel("ชื่อบริการ").fill("Private bill");
  await page.getByLabel("ยอดต่อรอบ").fill("75");
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await page.getByRole("button", { name: "แก้ไข Private bill" }).click();
  await pool.query(
    "UPDATE sessions SET expires_at=now() WHERE account_id=(SELECT id FROM accounts WHERE email=$1)",
    ["expiry@example.test"],
  );
  await page.getByRole("button", { name: "บันทึกบริการ" }).click();
  await browserExpect(page.getByRole("main").getByRole("alert")).toContainText(
    "เซสชันหมดอายุ",
  );
  await browserExpect(
    page.getByRole("button", { name: "เข้าสู่ระบบ" }),
  ).toBeVisible();
  await browserExpect(
    page.getByText("Private bill", { exact: true }),
  ).toHaveCount(0);
  await browserExpect(page.getByLabel("ชื่อบริการ")).toHaveCount(0);
  await page.close();
}, 30000);

it("saves and synchronizes new billing cycles and trial dates across account sessions", async () => {
  const a = await browser.newPage();
  const b = await browser.newPage();
  try {
    await a.goto(origin + "/tracker/");
    await login(a, "cycles-sync@example.test");

    await a.getByRole("button", { name: "เพิ่มบริการ" }).click();
    await a.getByLabel("ชื่อบริการ").fill("ค่าเทอมบัญชี");
    await a.getByLabel("รอบบิล").selectOption("custom_dates");
    await a.getByLabel("ยอด (รายการ 1)").fill("12000");
    await a.getByLabel("ยอด (รายการ 2)").fill("12000");
    await a.getByRole("button", { name: "บันทึกบริการ" }).click();
    await browserExpect(
      a.getByRole("region", { name: "เฉลี่ยต่อเดือน" }),
    ).toContainText("฿2,000.00");

    await a.getByRole("button", { name: "เพิ่มบริการ" }).click();
    await a.getByLabel("ชื่อบริการ").fill("ทดลองสตรีมมิ่ง");
    await a.getByLabel("ยอดต่อรอบ").fill("349");
    await a.getByLabel("วันสิ้นสุดทดลองใช้").fill("2099-12-18");
    await a.getByLabel("วันเรียกเก็บครั้งถัดไป").fill("2099-12-20");
    await a.getByRole("button", { name: "บันทึกบริการ" }).click();
    await browserExpect(a.locator(".upcoming")).toContainText("ช่วงทดลองใช้");

    await b.goto(origin + "/tracker/");
    await login(b, "cycles-sync@example.test");
    await browserExpect(
      b.getByRole("region", { name: "เฉลี่ยต่อเดือน" }),
    ).toContainText("฿2,349.00");
    await browserExpect(b.locator(".upcoming")).toContainText("ค่าเทอมบัญชี");
    await browserExpect(b.locator(".upcoming")).toContainText("ทดลองสตรีมมิ่ง");
    await browserExpect(b.locator(".upcoming")).toContainText("ช่วงทดลองใช้");
  } finally {
    await a.close();
    await b.close();
  }
}, 45000);
