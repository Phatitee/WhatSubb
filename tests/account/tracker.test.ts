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
  await page.getByLabel("Display name").fill(name);
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Create account" }).click();
  await browserExpect(page.getByLabel("6-digit verification code")).toBeVisible();
  await page.getByLabel("6-digit verification code").fill(inbox.get(email)!);
  await page.getByRole("button", { name: "Verify and sign in" }).click();
  await browserExpect(page).toHaveURL(origin + "/app/");
  await browserExpect(page.getByRole("button", { name })).toBeVisible();
}

async function signIn(page: Page, email: string, password: string, name: string) {
  await page.goto(origin + "/login/");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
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
      a.getByRole("button", { name: "Add your first bill" }),
    ).toBeVisible();

    await a.getByRole("button", { name: "Add bill" }).click();
    await a.getByRole("button", { name: /^Add manually/ }).click();
    await a.getByLabel("Bill name").fill("Shared");
    await a.getByLabel("Amount per bill").fill("129");
    await a.getByRole("button", { name: "Save bill" }).click();
    // The form closes once the bill is stored. Leaving earlier would cancel the request.
    await browserExpect(a.getByLabel("Bill name")).toHaveCount(0);

    await a.goto(origin + "/app/bills/");
    await browserExpect(
      a.getByRole("button", { name: "Edit Shared" }),
    ).toBeVisible();

    await signIn(b, "tracker@example.test", "correct-horse", "Ploy");
    await b.goto(origin + "/app/bills/");
    await b.getByRole("button", { name: "Edit Shared" }).click();
    await b.getByLabel("Amount per bill").fill("199");

    await a.getByRole("button", { name: "Edit Shared" }).click();
    await a.getByLabel("Amount per bill").fill("159");
    await a.getByRole("button", { name: "Save bill" }).click();
    await browserExpect(a.getByLabel("Bill name")).toHaveCount(0);

    await b.getByRole("button", { name: "Save bill" }).click();
    await browserExpect(b.locator("dialog.pulse-flow").getByRole("alert")).toContainText(
      "This bill changed on another device",
    );
    await browserExpect(b.getByLabel("Amount per bill")).toHaveValue("199");
    // The page behind is inert while the dialog is open, so the dialog offers the reload itself
    await b.locator("dialog.pulse-flow").getByRole("button", { name: "Load latest bills" }).click();
    await browserExpect(b.locator("dialog.pulse-flow")).toHaveCount(0);
    await browserExpect(b.locator(".billList article")).toContainText("159.00");

    await b.getByRole("button", { name: "Edit Shared" }).click();
    await b.getByLabel("Bill name").fill("Updated");
    await b.getByRole("button", { name: "Save bill" }).click();
    await browserExpect(b.getByLabel("Bill name")).toHaveCount(0);

    await a.reload();
    await browserExpect(
      a.getByRole("button", { name: "Edit Updated" }),
    ).toBeVisible();

    b.once("dialog", (dialog) => dialog.accept());
    await b.getByRole("button", { name: "Delete Updated" }).click();
    await browserExpect(b.locator(".billList article")).toHaveCount(0);

    await a.reload();
    await browserExpect(
      a.getByText("Add your first bill to see what you’ll owe each month."),
    ).toBeVisible();

    await a.getByRole("button", { name: "Ploy" }).click();
    await a.getByRole("menuitem", { name: "Sign out" }).click();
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
      page.getByTestId("schedule-skeleton"),
    ).toBeVisible();
    await browserExpect(
      page.getByTestId("schedule-skeleton"),
    ).not.toContainText("฿");
    unblock();
    await browserExpect(
      page.getByRole("main").getByRole("alert"),
    ).toContainText("Couldn’t load your bills");
    await page.getByRole("button", { name: "Retry" }).click();
    await browserExpect(
      page.getByRole("button", { name: "Add your first bill" }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Add bill" }).click();
    await page.getByRole("button", { name: /^Add manually/ }).click();
    await page.getByLabel("Bill name").fill("Private bill");
    await page.getByLabel("Amount per bill").fill("75");
    await page.getByRole("button", { name: "Save bill" }).click();
    // The form closes once the bill is stored. Leaving earlier would cancel the request.
    await browserExpect(page.getByLabel("Bill name")).toHaveCount(0);

    await page.goto(origin + "/app/bills/");
    await page.getByRole("button", { name: "Edit Private bill" }).click();

    await pool.query(
      "UPDATE sessions SET expires_at=now() WHERE account_id=(SELECT id FROM accounts WHERE email=$1)",
      ["expiry@example.test"],
    );
    await page.getByRole("button", { name: "Save bill" }).click();
    // The bills page is kept so sign-in can return there
    await browserExpect(page).toHaveURL(
      origin + "/login/?reason=expired&next=%2Fapp%2Fbills%2F",
    );
    await browserExpect(page.getByRole("status")).toContainText("Your session expired");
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
    await page.getByLabel("Display name").fill("Mint");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill("initial-pass");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Create account" }).click();
    await browserExpect(page.getByLabel("6-digit verification code")).toBeVisible();
    const firstCode = inbox.get(email)!;

    await page.goto(origin + "/login/");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill("initial-pass");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await browserExpect(page.getByLabel("6-digit verification code")).toBeVisible();
    const resentCode = inbox.get(email)!;
    await page.getByLabel("6-digit verification code").fill(resentCode);
    await page.getByRole("button", { name: "Verify and sign in" }).click();
    await browserExpect(page).toHaveURL(origin + "/app/");
    await browserExpect(page.getByRole("button", { name: "Mint" })).toBeVisible();

    await page.getByRole("button", { name: "Mint" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await browserExpect(page).toHaveURL(origin + "/login/");

    await page.getByRole("button", { name: "Forgot password?" }).click();
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Send 6-digit code" }).click();
    await browserExpect(page.getByLabel("6-digit verification code")).toBeVisible();
    const resetCode = inbox.get(email)!;
    if (resetCode === firstCode) {
      // fine if coincidentally equal, still valid for reset_password purpose
    }
    await page.getByLabel("6-digit verification code").fill(resetCode);
    await page.getByRole("button", { name: "Continue" }).click();
    await browserExpect(page.getByLabel("New password", { exact: true })).toBeVisible();
    await page.getByLabel("New password", { exact: true }).fill("updated-pass-9");
    await page
      .getByRole("button", { name: "Save new password and sign in" })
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

    await a.getByRole("button", { name: "Add bill" }).click();
    await a.getByRole("button", { name: /^Add manually/ }).click();
    await a.getByLabel("Bill name").fill("ค่าเทอมบัญชี");
    await a.getByLabel("Billing cycle").selectOption("custom_dates");
    await a.getByLabel("Amount (entry 1)").fill("12000");
    await a.getByLabel("Amount (entry 2)").fill("12000");
    await a.getByRole("button", { name: "Save bill" }).click();
    await browserExpect(
      a.getByRole("region", { name: "Monthly average" }),
    ).toContainText("฿2,000.00");

    await a.getByRole("button", { name: "Add bill" }).click();
    await a.getByRole("button", { name: /^Add manually/ }).click();
    await a.getByLabel("Bill name").fill("ทดลองสตรีมมิ่ง");
    await a.getByLabel("Amount per bill").fill("349");
    await a.getByText("More options").click();
    await a.getByLabel("Trial end date").fill("2099-12-18");
    await a.getByLabel("Next billing date").fill("2099-12-20");
    await a.getByRole("button", { name: "Save bill" }).click();

    await signIn(b, "cycles-sync@example.test", "correct-horse", "Cycle");
    await browserExpect(
      b.getByRole("region", { name: "Monthly average" }),
    ).toContainText("฿2,349.00");
    await b.goto(origin + "/app/bills/");
    await browserExpect(b.locator(".billList")).toContainText("ค่าเทอมบัญชี");
    await browserExpect(b.locator(".billList")).toContainText("ทดลองสตรีมมิ่ง");
    await browserExpect(b.locator(".billList")).toContainText("Trial ends 18 December 2099");
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
}, 45000);
