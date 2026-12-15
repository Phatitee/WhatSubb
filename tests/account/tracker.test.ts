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
import { beforeAll, afterAll, it } from "vitest";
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

async function signUpAndVerify(
  page: Page,
  name: string,
  email: string,
  password: string,
) {
  await page.goto(origin + "/login/?mode=signup");
  await page.getByLabel("ชื่อที่แสดง").fill(name);
  await page.getByLabel("อีเมล").fill(email);
  await page.getByLabel("รหัสผ่าน", { exact: true }).fill(password);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "สร้างบัญชี" }).click();
  await browserExpect(page.getByLabel("รหัสยืนยัน 6 หลัก")).toBeVisible();
  await page.getByLabel("รหัสยืนยัน 6 หลัก").fill(inbox.get(email)!);
  await page.getByRole("button", { name: "ยืนยันและเข้าสู่ระบบ" }).click();
  await browserExpect(page).toHaveURL(origin + "/app/");
  await browserExpect(page.getByRole("button", { name })).toBeVisible();
}

async function signIn(page: Page, email: string, password: string, name: string) {
  await page.goto(origin + "/login/");
  await page.getByLabel("อีเมล").fill(email);
  await page.getByLabel("รหัสผ่าน", { exact: true }).fill(password);
  await page.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
  await browserExpect(page).toHaveURL(origin + "/app/");
  await browserExpect(page.getByRole("button", { name })).toBeVisible();
}

it("signs up, verifies, synchronizes two sessions, protects stale edits, and signs out to /login/", async () => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();

  try {
    await a.goto(origin + "/tracker/");
    await browserExpect(a).toHaveURL(origin + "/login/");

    await signUpAndVerify(a, "Ploy", "tracker@example.test", "correct-horse");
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

    await signIn(b, "tracker@example.test", "correct-horse", "Ploy");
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

    await a.getByRole("button", { name: "Ploy" }).click();
    await a.getByRole("menuitem", { name: "ออกจากระบบ" }).click();
    await browserExpect(a).toHaveURL(origin + "/login/");
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
}, 60000);

it("shows loading and retry separately from an empty account and redirects to /login/ after session expiry", async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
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

    await signUpAndVerify(page, "Nid", "expiry@example.test", "correct-horse");
    await browserExpect(
      page.getByText("กำลังเปิดรายการที่บันทึกไว้"),
    ).toBeVisible();
    unblock();
    await browserExpect(
      page.getByRole("main").getByRole("alert"),
    ).toContainText("โหลดรายการบัญชีไม่สำเร็จ");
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
    await browserExpect(page).toHaveURL(origin + "/login/?reason=expired");
    await browserExpect(page.getByRole("status")).toContainText("เซสชันหมดอายุ");
    await browserExpect(
      page.getByText("Private bill", { exact: true }),
    ).toHaveCount(0);
  } finally {
    await ctx.close();
  }
}, 40000);

it("opens verify on unverified password sign-in and completes forgot password flow", async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    const email = "recover@example.test";
    await page.goto(origin + "/login/?mode=signup");
    await page.getByLabel("ชื่อที่แสดง").fill("Mint");
    await page.getByLabel("อีเมล").fill(email);
    await page.getByLabel("รหัสผ่าน", { exact: true }).fill("initial-pass");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "สร้างบัญชี" }).click();
    await browserExpect(page.getByLabel("รหัสยืนยัน 6 หลัก")).toBeVisible();
    const firstCode = inbox.get(email)!;

    await page.goto(origin + "/login/");
    await page.getByLabel("อีเมล").fill(email);
    await page.getByLabel("รหัสผ่าน", { exact: true }).fill("initial-pass");
    await page.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
    await browserExpect(page.getByLabel("รหัสยืนยัน 6 หลัก")).toBeVisible();
    const resentCode = inbox.get(email)!;
    await page.getByLabel("รหัสยืนยัน 6 หลัก").fill(resentCode);
    await page.getByRole("button", { name: "ยืนยันและเข้าสู่ระบบ" }).click();
    await browserExpect(page).toHaveURL(origin + "/app/");
    await browserExpect(page.getByRole("button", { name: "Mint" })).toBeVisible();

    await page.getByRole("button", { name: "Mint" }).click();
    await page.getByRole("menuitem", { name: "ออกจากระบบ" }).click();
    await browserExpect(page).toHaveURL(origin + "/login/");

    await page.getByRole("button", { name: "ลืมรหัสผ่าน?" }).click();
    await page.getByLabel("อีเมล").fill(email);
    await page.getByRole("button", { name: "ส่งรหัส 6 หลัก" }).click();
    await browserExpect(page.getByLabel("รหัสยืนยัน 6 หลัก")).toBeVisible();
    const resetCode = inbox.get(email)!;
    if (resetCode === firstCode) {
      // fine if coincidentally equal, still valid for reset_password purpose
    }
    await page.getByLabel("รหัสยืนยัน 6 หลัก").fill(resetCode);
    await page.getByRole("button", { name: "ถัดไป" }).click();
    await browserExpect(page.getByLabel("รหัสผ่านใหม่", { exact: true })).toBeVisible();
    await page.getByLabel("รหัสผ่านใหม่", { exact: true }).fill("updated-pass-9");
    await page
      .getByRole("button", { name: "บันทึกรหัสผ่านใหม่และเข้าสู่ระบบ" })
      .click();
    await browserExpect(page).toHaveURL(origin + "/app/");
    await browserExpect(page.getByRole("button", { name: "Mint" })).toBeVisible();
  } finally {
    await ctx.close();
  }
}, 40000);

it("saves and synchronizes new billing cycles and trial dates across account sessions", async () => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  try {
    await signUpAndVerify(a, "Cycle", "cycles-sync@example.test", "correct-horse");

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

    await signIn(b, "cycles-sync@example.test", "correct-horse", "Cycle");
    await browserExpect(
      b.getByRole("region", { name: "เฉลี่ยต่อเดือน" }),
    ).toContainText("฿2,349.00");
    await browserExpect(b.locator(".upcoming")).toContainText("ค่าเทอมบัญชี");
    await browserExpect(b.locator(".upcoming")).toContainText("ทดลองสตรีมมิ่ง");
    await browserExpect(b.locator(".upcoming")).toContainText("ช่วงทดลองใช้");
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
}, 45000);
