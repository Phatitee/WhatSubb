import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../src/api";
import type { DeletionAuditRecord } from "../../src/audit";
import type { DnsResolveFn } from "../../src/logos";
import { outboxEmailSender, type EmailMessage } from "../../src/mail";
import { processDueReminders } from "../../src/reminders";

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

let db: StartedPostgreSqlContainer;
let pool: Pool;
let app: INestApplication;
let base: string;
let mockHttpsServer: https.Server;
let mockHttpsPort: number;
let certDir: string;

const origin = "https://whatsubb.example.test";
const defaultPassword = "level1-password-1";
const inbox = new Map<string, string>();
const auditEvents: DeletionAuditRecord[] = [];
const sentEmails: EmailMessage[] = [];
let currentNow = new Date("2028-01-20T00:00:00Z");

const dnsRecords = new Map<string, { address: string; family: 4 | 6 }[]>();
let upstreamHits = 0;

const mockResolveDns: DnsResolveFn = async (hostname) => {
  const mapped = dnsRecords.get(hostname);
  if (!mapped) {
    return [{ address: "93.184.216.34", family: 4 }];
  }
  return mapped;
};

function call(
  path: string,
  method = "GET",
  body?: object,
  headers: Record<string, string> = {},
) {
  return fetch(base + path, {
    method,
    headers: { origin, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function signupAndLogin(email: string, name = "Tester") {
  const signup = await call("/auth/signup", "POST", {
    name,
    email,
    password: defaultPassword,
    consent: true,
  });
  expect(signup.status).toBe(202);
  const code = inbox.get(email)!;
  const verify = await call(
    "/auth/verify-email",
    "POST",
    { email, code },
    { cookie: signup.headers.get("set-cookie")!.split(";")[0] },
  );
  expect(verify.status).toBe(204);
  return verify.headers.get("set-cookie")!.split(";")[0];
}

async function loginExisting(email: string) {
  const res = await call("/auth/login", "POST", {
    email,
    password: defaultPassword,
  });
  expect(res.status).toBe(204);
  return res.headers.get("set-cookie")!.split(";")[0];
}

describe("Level 1 backend (C-05, C-08, C-19, C-20, Logos)", () => {
  beforeAll(async () => {
    certDir = await mkdtemp(join(tmpdir(), "whatsubb-tls-"));
    const keyPath = join(certDir, "key.pem");
    const certPath = join(certDir, "cert.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
      ],
      { stdio: "ignore" },
    );
    const [key, cert] = await Promise.all([
      readFile(keyPath),
      readFile(certPath),
    ]);

    mockHttpsServer = https.createServer({ key, cert }, (req, res) => {
      upstreamHits++;
      const host = String(req.headers.host ?? "").split(":")[0];
      const url = req.url ?? "/";

      if (host === "brand.com" && url === "/apple-touch-icon.png") {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(VALID_PNG);
        return;
      }
      if (host === "svgbrand.com" && url === "/favicon.svg") {
        res.writeHead(200, { "content-type": "image/svg+xml" });
        res.end(
          '<svg viewBox="0 0 16 16" onload="alert(1)"><script>steal()</script><path d="M0 0h16v16z"/></svg>',
        );
        return;
      }
      if (host === "redirect-ok.com" && url === "/apple-touch-icon.png") {
        res.writeHead(302, {
          location: "https://brand.com/apple-touch-icon.png",
        });
        res.end();
        return;
      }
      if (host === "redirect-http.com") {
        res.writeHead(302, { location: "http://brand.com/apple-touch-icon.png" });
        res.end();
        return;
      }
      if (host === "redirect-private.com") {
        res.writeHead(302, {
          location: "https://private-target.com/apple-touch-icon.png",
        });
        res.end();
        return;
      }
      if (host === "redirect-loop.com") {
        const count = Number(new URL(url, "https://redirect-loop.com").searchParams.get("n") ?? "0");
        res.writeHead(302, {
          location: `https://redirect-loop.com/apple-touch-icon.png?n=${count + 1}`,
        });
        res.end();
        return;
      }
      if (host === "oversized.com" && url === "/apple-touch-icon.png") {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(Buffer.concat([VALID_PNG, Buffer.alloc(210 * 1024)]));
        return;
      }
      if (host === "html-only.com") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html>not an image</html>");
        return;
      }
      if (host === "slow.com") {
        setTimeout(() => {
          if (!res.destroyed) {
            res.writeHead(200, { "content-type": "image/png" });
            res.end(VALID_PNG);
          }
        }, 1200);
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolve) => {
      mockHttpsServer.listen(0, "127.0.0.1", () => resolve());
    });
    const address = mockHttpsServer.address();
    if (!address || typeof address === "string") {
      throw new Error("Mock HTTPS server failed to bind");
    }
    mockHttpsPort = address.port;

    db = await new PostgreSqlContainer("postgres:16-alpine").start();
    const databaseUrl = db.getConnectionUri();
    await runner({
      databaseUrl,
      dir: fileURLToPath(new URL("../../db/migrations/", import.meta.url)),
      migrationsTable: "pgmigrations",
      direction: "up",
      log: () => {},
    });
    pool = new Pool({ connectionString: databaseUrl });
    app = await createApi({
      pool,
      origin,
      now: () => currentNow,
      sendCode: async (email, code) => {
        inbox.set(email, code);
      },
      sendEmail: async (message) => {
        sentEmails.push(message);
        return { messageId: `mock-${sentEmails.length}` };
      },
      auditLogger: (record) => {
        auditEvents.push(record);
      },
      logoOptions: {
        rateLimitMax: 25,
        cacheTtlMs: 60_000,
        fetchOptions: {
          timeoutMs: 600,
          resolveDns: mockResolveDns,
          testHttpsPort: mockHttpsPort,
          testRejectUnauthorized: false,
          testConnectAddress: "127.0.0.1",
        },
      },
    });
    await app.listen(0, "127.0.0.1");
    base = (await app.getUrl()) + "/api/v1";
  }, 120_000);

  beforeEach(async () => {
    currentNow = new Date("2028-01-20T00:00:00Z");
    inbox.clear();
    auditEvents.length = 0;
    sentEmails.length = 0;
    upstreamHits = 0;
    dnsRecords.clear();
    await pool.query("TRUNCATE login_rate_limits, logo_cache");
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.stop();
    await new Promise<void>((resolve) => mockHttpsServer?.close(() => resolve()));
    if (certDir) await rm(certDir, { recursive: true, force: true });
  }, 30_000);

  it("C-05: defaults category to other, validates fixed set, and filters strictly per account", async () => {
    const alice = await signupAndLogin("cat-alice@example.test", "Alice");
    const bob = await signupAndLogin("cat-bob@example.test", "Bob");

    const defaultRes = await call(
      "/subscriptions",
      "POST",
      {
        name: "Misc bill",
        amountInMinorUnits: 10000,
        currency: "THB",
        cycle: "monthly",
      },
      { cookie: alice },
    );
    expect(defaultRes.status).toBe(201);
    const misc = await defaultRes.json();
    expect(misc.category).toBe("other");

    const vehicleRes = await call(
      "/subscriptions",
      "POST",
      {
        name: "Car tax",
        amountInMinorUnits: 115500,
        currency: "THB",
        cycle: "annual",
        category: "vehicle",
      },
      { cookie: alice },
    );
    expect(vehicleRes.status).toBe(201);
    const carTax = await vehicleRes.json();
    expect(carTax.category).toBe("vehicle");

    // Bob creates a vehicle bill too — Alice must never see it
    expect(
      (
        await call(
          "/subscriptions",
          "POST",
          {
            name: "Bob car tax",
            amountInMinorUnits: 50000,
            currency: "THB",
            cycle: "annual",
            category: "vehicle",
          },
          { cookie: bob },
        )
      ).status,
    ).toBe(201);

    // Invalid category rejected on POST and GET filter
    expect(
      (
        await call(
          "/subscriptions",
          "POST",
          {
            name: "Bad cat",
            amountInMinorUnits: 10000,
            currency: "THB",
            cycle: "monthly",
            category: "groceries",
          },
          { cookie: alice },
        )
      ).status,
    ).toBe(400);
    expect(
      (await call("/subscriptions?category=groceries", "GET", undefined, { cookie: alice })).status,
    ).toBe(400);

    const aliceVehicles = await (
      await call("/subscriptions?category=vehicle", "GET", undefined, { cookie: alice })
    ).json();
    expect(aliceVehicles).toEqual([carTax]);

    // Update category via PATCH
    const patched = await call(
      `/subscriptions/${misc.id}`,
      "PATCH",
      { category: "home_utilities" },
      { cookie: alice, "if-match": '"1"' },
    );
    expect(patched.status).toBe(200);
    expect((await patched.json()).category).toBe("home_utilities");

    const aliceUtilities = await (
      await call("/subscriptions?category=home_utilities", "GET", undefined, { cookie: alice })
    ).json();
    expect(aliceUtilities).toHaveLength(1);
    expect(aliceUtilities[0].id).toBe(misc.id);
  });

  it("C-08: confirms paid from scheduled occurrence with leap-day clamp, idempotency, history, account isolation, and undo", async () => {
    const alice = await signupAndLogin("pay-alice@example.test", "Alice");
    const bob = await signupAndLogin("pay-bob@example.test", "Bob");

    const created = await call(
      "/subscriptions",
      "POST",
      {
        name: "Streaming",
        amountInMinorUnits: 34900,
        currency: "THB",
        cycle: "monthly",
        category: "subscription",
        nextBillingDate: "2028-01-31",
        nextBillingDateSource: "user-confirmed",
      },
      { cookie: alice },
    );
    expect(created.status).toBe(201);
    const sub = await created.json();

    // Paid early on 2028-01-28, scheduled was 2028-01-31 -> MUST advance to 2028-02-29 (leap day!)
    const [r1, r2] = await Promise.all([
      call(
        `/subscriptions/${sub.id}/payments`,
        "POST",
        { paidOn: "2028-01-28", amountInMinorUnits: 34900, dueDate: "2028-01-31" },
        { cookie: alice },
      ),
      call(
        `/subscriptions/${sub.id}/payments`,
        "POST",
        { paidOn: "2028-01-28", amountInMinorUnits: 34900, dueDate: "2028-01-31" },
        { cookie: alice },
      ),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 201]);
    const body1 = await r1.json();
    const body2 = await r2.json();
    expect(body1.payment.id).toBe(body2.payment.id);
    expect(body1.subscription.nextBillingDate).toBe("2028-02-29");
    expect(body2.subscription.nextBillingDate).toBe("2028-02-29");
    expect([body1.idempotent, body2.idempotent].sort()).toEqual([false, true]);

    // Account isolation on payment history, confirm, and undo
    expect(
      (await call(`/subscriptions/${sub.id}/payments`, "GET", undefined, { cookie: bob })).status,
    ).toBe(404);
    expect(
      (
        await call(
          `/subscriptions/${sub.id}/payments`,
          "POST",
          { paidOn: "2028-02-29", amountInMinorUnits: 34900 },
          { cookie: bob },
        )
      ).status,
    ).toBe(404);
    expect(
      (await call(`/subscriptions/${sub.id}/payments/undo`, "POST", {}, { cookie: bob })).status,
    ).toBe(404);

    // Confirm second occurrence (2028-02-29 -> 2028-03-31, keeping the 31st anchor day)
    const second = await call(
      `/subscriptions/${sub.id}/payments`,
      "POST",
      { paidOn: "2028-02-29", amountInMinorUnits: 35900 },
      { cookie: alice },
    );
    expect(second.status).toBe(201);
    const secondBody = await second.json();
    expect(secondBody.subscription.nextBillingDate).toBe("2028-03-31");
    expect(secondBody.subscription.billingAnchorDay).toBe(31);

    // Payment history lists both newest first
    const history = await (
      await call(`/subscriptions/${sub.id}/payments`, "GET", undefined, { cookie: alice })
    ).json();
    expect(history).toHaveLength(2);
    expect(history[0].scheduledDueDate).toBe("2028-02-29");
    expect(history[0].amountInMinorUnits).toBe(35900);
    expect(history[1].scheduledDueDate).toBe("2028-01-31");

    // Cannot undo older (non-latest) payment via DELETE /:paymentId
    expect(
      (
        await call(
          `/subscriptions/${sub.id}/payments/${history[1].id}`,
          "DELETE",
          undefined,
          { cookie: alice },
        )
      ).status,
    ).toBe(409);

    // Undo second payment -> restores 2028-02-29
    const undo2 = await call(
      `/subscriptions/${sub.id}/payments/undo`,
      "POST",
      {},
      { cookie: alice },
    );
    expect(undo2.status).toBe(200);
    expect((await undo2.json()).subscription.nextBillingDate).toBe("2028-02-29");

    // Undo first payment -> restores EXACT 2028-01-31 (not 2028-01-29!)
    const undo1 = await call(
      `/subscriptions/${sub.id}/payments/undo`,
      "POST",
      {},
      { cookie: alice },
    );
    expect(undo1.status).toBe(200);
    expect((await undo1.json()).subscription.nextBillingDate).toBe("2028-01-31");

    // No more payments to undo
    expect(
      (await call(`/subscriptions/${sub.id}/payments/undo`, "POST", {}, { cookie: alice })).status,
    ).toBe(404);

    // Installment closes on final payment and rejects further payments; undo re-opens it
    const instRes = await call(
      "/subscriptions",
      "POST",
      {
        name: "Phone 0%",
        amountInMinorUnits: 300000,
        currency: "THB",
        cycle: "installments",
        category: "installment",
        installmentsTotal: 2,
        installmentsPaid: 1,
        nextBillingDate: "2028-01-31",
        nextBillingDateSource: "user-confirmed",
      },
      { cookie: alice },
    );
    const inst = await instRes.json();
    const finalPay = await call(
      `/subscriptions/${inst.id}/payments`,
      "POST",
      { paidOn: "2028-01-31", amountInMinorUnits: 300000 },
      { cookie: alice },
    );
    expect(finalPay.status).toBe(201);
    const finalBody = await finalPay.json();
    expect(finalBody.subscription.installmentsPaid).toBe(2);
    expect(finalBody.subscription.nextBillingDate).toBeNull();

    // Extra payment on closed installment -> 409
    expect(
      (
        await call(
          `/subscriptions/${inst.id}/payments`,
          "POST",
          { paidOn: "2028-02-28", amountInMinorUnits: 300000 },
          { cookie: alice },
        )
      ).status,
    ).toBe(409);

    // Undo restores installment to open state
    const undoInst = await call(
      `/subscriptions/${inst.id}/payments/undo`,
      "POST",
      {},
      { cookie: alice },
    );
    expect(undoInst.status).toBe(200);
    const undoInstBody = await undoInst.json();
    expect(undoInstBody.subscription.installmentsPaid).toBe(1);
    expect(undoInstBody.subscription.nextBillingDate).toBe("2028-01-31");
  });

  it("C-08: switching a weekly-advanced bill to monthly re-anchors on its current due day", async () => {
    const cookie = await signupAndLogin("weekly-switch@example.test", "Weekly Switch");
    const sub = await (
      await call(
        "/subscriptions",
        "POST",
        {
          name: "Gym",
          amountInMinorUnits: 50000,
          currency: "THB",
          cycle: "weekly",
          nextBillingDate: "2028-01-05",
          nextBillingDateSource: "user-confirmed",
        },
        { cookie },
      )
    ).json();
    for (const dueDate of ["2028-01-05", "2028-01-12"]) {
      expect(
        (
          await call(
            `/subscriptions/${sub.id}/payments`,
            "POST",
            { paidOn: dueDate, dueDate },
            { cookie },
          )
        ).status,
      ).toBe(201);
    }
    const switched = await call(
      `/subscriptions/${sub.id}`,
      "PATCH",
      { cycle: "monthly" },
      { cookie, "if-match": '"3"' },
    );
    expect(switched.status).toBe(200);
    const switchedBody = await switched.json();
    expect(switchedBody.nextBillingDate).toBe("2028-01-19");
    expect(switchedBody.billingAnchorDay).toBe(19);
    const paid = await call(
      `/subscriptions/${sub.id}/payments`,
      "POST",
      { paidOn: "2028-01-19", dueDate: "2028-01-19" },
      { cookie },
    );
    expect((await paid.json()).subscription.nextBillingDate).toBe("2028-02-19");
  });

  it("C-08: paying a custom_dates occurrence early moves reminders and the next pay call to the following occurrence", async () => {
    currentNow = new Date("2028-02-20T00:00:00Z");
    let cookie = await signupAndLogin("custom-pay@example.test", "Custom Payer");
    const created = await call(
      "/subscriptions",
      "POST",
      {
        name: "Tuition",
        amountInMinorUnits: 60000,
        currency: "THB",
        cycle: "custom_dates",
        customDates: [
          { month: 3, day: 1, amountInMinorUnits: 10000 },
          { month: 6, day: 1, amountInMinorUnits: 20000 },
          { month: 9, day: 1, amountInMinorUnits: 30000 },
        ],
      },
      { cookie },
    );
    expect(created.status).toBe(201);
    const sub = await created.json();
    const pendingTargets = async () =>
      (
        await (
          await call(`/subscriptions/${sub.id}/reminders`, "GET", undefined, { cookie })
        ).json()
      ).jobs
        .filter((job: { status: string }) => job.status === "pending")
        .map((job: { targetDate: string }) => job.targetDate);
    expect(await pendingTargets()).toEqual(["2028-03-01"]);

    const early = await call(
      `/subscriptions/${sub.id}/payments`,
      "POST",
      { paidOn: "2028-02-20", dueDate: "2028-03-01" },
      { cookie },
    );
    expect(early.status).toBe(201);
    const earlyBody = await early.json();
    expect(earlyBody.payment.amountInMinorUnits).toBe(10000);
    expect(earlyBody.subscription.nextBillingDate).toBe("2028-06-01");
    expect(await pendingTargets()).toEqual(["2028-06-01"]);

    const workerMail: EmailMessage[] = [];
    await processDueReminders(
      pool,
      async (message) => {
        workerMail.push(message);
        return { messageId: `custom-${workerMail.length}` };
      },
      origin,
      new Date("2028-02-26T02:00:00Z"),
    );
    expect(workerMail.filter((message) => message.to === "custom-pay@example.test")).toEqual([]);

    currentNow = new Date("2028-06-02T00:00:00Z");
    cookie = await loginExisting("custom-pay@example.test");
    const skipAhead = await call(
      `/subscriptions/${sub.id}/payments`,
      "POST",
      { paidOn: "2028-06-02", dueDate: "2028-09-01" },
      { cookie },
    );
    expect(skipAhead.status).toBe(409);
    const missed = await call(
      `/subscriptions/${sub.id}/payments`,
      "POST",
      { paidOn: "2028-06-02", dueDate: "2028-06-01" },
      { cookie },
    );
    expect(missed.status).toBe(201);
    const missedBody = await missed.json();
    expect(missedBody.payment.amountInMinorUnits).toBe(20000);
    expect(missedBody.subscription.nextBillingDate).toBe("2028-09-01");

    const renamed = await call(
      `/subscriptions/${sub.id}`,
      "PATCH",
      { name: "Tuition fees" },
      { cookie, "if-match": `"${missedBody.subscription.version}"` },
    );
    expect(renamed.status).toBe(200);
    expect((await renamed.json()).nextBillingDate).toBe("2028-09-01");
    expect(await pendingTargets()).toEqual(["2028-09-01"]);
  });

  it("C-19: self-service deletes bill, deletes all data, and deletes account with session invalidation, stopped reminders, re-signup, and PII-free audit logs", async () => {
    const email = "delete-me@example.test";
    const alice1 = await signupAndLogin(email, "Alice Delete");
    const alice2 = await loginExisting(email);
    const bob = await signupAndLogin("delete-bob@example.test", "Bob Keep");

    const subA1 = await (
      await call(
        "/subscriptions",
        "POST",
        {
          name: "Secret Bill 1",
          amountInMinorUnits: 49900,
          currency: "THB",
          cycle: "monthly",
          nextBillingDate: "2028-01-28",
          nextBillingDateSource: "user-confirmed",
        },
        { cookie: alice1 },
      )
    ).json();
    await call(
      `/subscriptions/${subA1.id}/payments`,
      "POST",
      { paidOn: "2028-01-20", amountInMinorUnits: 49900 },
      { cookie: alice1 },
    );
    const subA2 = await (
      await call(
        "/subscriptions",
        "POST",
        {
          name: "Secret Bill 2",
          amountInMinorUnits: 19900,
          currency: "THB",
          cycle: "monthly",
          nextBillingDate: "2028-01-26",
          nextBillingDateSource: "user-confirmed",
        },
        { cookie: alice1 },
      )
    ).json();
    await call(
      "/subscriptions",
      "POST",
      {
        name: "Bob Bill",
        amountInMinorUnits: 9900,
        currency: "THB",
        cycle: "monthly",
        nextBillingDate: "2028-01-26",
        nextBillingDateSource: "user-confirmed",
      },
      { cookie: bob },
    );

    // 1. Delete single bill cascades its payment history and reminder jobs
    expect(
      (
        await call(`/subscriptions/${subA1.id}`, "DELETE", undefined, {
          cookie: alice1,
          "if-match": '"2"',
        })
      ).status,
    ).toBe(204);
    expect(
      (await pool.query("SELECT 1 FROM payments WHERE subscription_id = $1", [subA1.id])).rowCount,
    ).toBe(0);
    expect(
      (await pool.query("SELECT 1 FROM reminder_jobs WHERE subscription_id = $1", [subA1.id])).rowCount,
    ).toBe(0);

    // 2. Delete all my data wipes remaining bills for Alice only, session remains valid
    expect((await call("/me/data", "DELETE", undefined, { cookie: alice1 })).status).toBe(204);
    expect(
      await (await call("/subscriptions", "GET", undefined, { cookie: alice1 })).json(),
    ).toEqual([]);
    expect(
      await (await call("/subscriptions", "GET", undefined, { cookie: bob })).json(),
    ).toHaveLength(1);
    expect((await call("/me", "GET", undefined, { cookie: alice1 })).status).toBe(200);

    // Re-add a bill with a pending reminder before deleting account
    await call(
      "/subscriptions",
      "POST",
      {
        name: "Will Stop Reminder",
        amountInMinorUnits: 29900,
        currency: "THB",
        cycle: "monthly",
        nextBillingDate: "2028-01-25",
        nextBillingDateSource: "user-confirmed",
      },
      { cookie: alice1 },
    );
    expect(
      (
        await pool.query(
          "SELECT 1 FROM reminder_jobs j JOIN accounts a ON a.id = j.account_id WHERE a.email = $1 AND j.status = 'pending'",
          [email],
        )
      ).rowCount,
    ).toBe(1);

    // 3. Delete account: invalidates ALL sessions, stops pending reminders, frees email for re-signup
    const delMe = await call("/me", "DELETE", undefined, { cookie: alice1 });
    expect(delMe.status).toBe(204);
    expect((await call("/me", "GET", undefined, { cookie: alice1 })).status).toBe(401);
    expect((await call("/me", "GET", undefined, { cookie: alice2 })).status).toBe(401);

    // Worker runs on reminder date (2028-01-22 09:00 Asia/Bangkok = 02:00Z): Alice gets 0 emails!
    const workerSummary = await processDueReminders(
      pool,
      async (msg) => {
        sentEmails.push(msg);
      },
      origin,
      new Date("2028-01-22T03:00:00Z"),
    );
    expect(workerSummary.sent).toBe(0);
    expect(sentEmails).toHaveLength(0);

    // Audit logs exist in DB and contain ZERO PII
    const { rows: auditRows } = await pool.query(
      "SELECT scope, account_hash, resource_hash, items_deleted FROM deletion_audit_logs ORDER BY created_at",
    );
    expect(auditRows.map((r) => r.scope)).toEqual([
      "subscription",
      "account_data",
      "account",
    ]);
    const serializedAudit = JSON.stringify({ auditRows, auditEvents });
    expect(serializedAudit).not.toContain(email);
    expect(serializedAudit).not.toContain("Alice Delete");
    expect(serializedAudit).not.toContain("Secret Bill");
    expect(serializedAudit).not.toContain("49900");
    expect(serializedAudit).not.toContain(subA2.name);

    // Same email can sign up again immediately as a fresh account
    const aliceReborn = await signupAndLogin(email, "Alice Reborn");
    const meReborn = await (
      await call("/me", "GET", undefined, { cookie: aliceReborn })
    ).json();
    expect(meReborn).toMatchObject({ email, name: "Alice Reborn", emailVerified: true });
    expect(
      await (await call("/subscriptions", "GET", undefined, { cookie: aliceReborn })).json(),
    ).toEqual([]);
  });

  it("C-20: schedules 3 days prior at 09:00 local time, sends once per window, respects off switches, supports multi-offsets and local outbox", async () => {
    const cookie = await signupAndLogin("remind@example.test", "Remind User");

    // Create bill due 2028-01-25 (default timezone Asia/Bangkok -> send 2028-01-22T09:00+07:00 = 2028-01-22T02:00Z)
    const sub = await (
      await call(
        "/subscriptions",
        "POST",
        {
          name: "Cloud Storage",
          amountInMinorUnits: 9900,
          currency: "THB",
          cycle: "monthly",
          nextBillingDate: "2028-01-25",
          nextBillingDateSource: "user-confirmed",
        },
        { cookie },
      )
    ).json();
    expect(sub.remindersEnabled).toBe(true);
    expect(sub.reminderOffsets).toEqual([3]);

    const remindersInfo = await (
      await call(`/subscriptions/${sub.id}/reminders`, "GET", undefined, { cookie })
    ).json();
    expect(remindersInfo.jobs).toHaveLength(1);
    expect(remindersInfo.jobs[0].scheduledFor).toBe("2028-01-22T02:00:00.000Z");

    // Changing account timezone shifts scheduled_for to 09:00 in America/New_York (EST UTC-5 -> 14:00Z)
    expect(
      (await call("/me", "PATCH", { timezone: "America/New_York" }, { cookie })).status,
    ).toBe(200);
    const shifted = await (
      await call(`/subscriptions/${sub.id}/reminders`, "GET", undefined, { cookie })
    ).json();
    expect(shifted.jobs[0].scheduledFor).toBe("2028-01-22T14:00:00.000Z");

    // Before 14:00Z: worker sends nothing
    const outboxDir = await mkdtemp(join(tmpdir(), "whatsubb-int-outbox-"));
    try {
      const outboxSend = outboxEmailSender(outboxDir, "noreply@whatsubb.test");
      const early = await processDueReminders(
        pool,
        outboxSend,
        origin,
        new Date("2028-01-22T13:59:00Z"),
      );
      expect(early.sent).toBe(0);

      // At 14:00Z: worker writes 1 email to local outbox with name, due date, amount, /app/ link
      const onTime = await processDueReminders(
        pool,
        outboxSend,
        origin,
        new Date("2028-01-22T14:00:00Z"),
      );
      expect(onTime.sent).toBe(1);

      // Re-running worker AND editing bill name MUST NOT send a duplicate for the same cycle
      await call(
        `/subscriptions/${sub.id}`,
        "PATCH",
        { name: "Cloud Storage Pro" },
        { cookie, "if-match": '"1"' },
      );
      const replay = await processDueReminders(
        pool,
        outboxSend,
        origin,
        new Date("2028-01-22T15:00:00Z"),
      );
      expect(replay.sent).toBe(0);

      const outboxLines = (await readFile(join(outboxDir, "outbox.jsonl"), "utf8"))
        .trim()
        .split("\n");
      expect(outboxLines).toHaveLength(1);
      const emailPayload = JSON.parse(outboxLines[0]);
      expect(emailPayload.to).toBe("remind@example.test");
      expect(emailPayload.text).toContain("Cloud Storage");
      expect(emailPayload.text).toContain("2028-01-25");
      expect(emailPayload.text).toContain("99.00 THB");
      expect(emailPayload.text).toContain(`${origin}/app/`);

      // Confirm paid advances to 2028-02-25 and creates a new reminder job for next cycle!
      await call(
        `/subscriptions/${sub.id}/payments`,
        "POST",
        { paidOn: "2028-01-25", amountInMinorUnits: 9900 },
        { cookie },
      );
      const afterPay = await (
        await call(`/subscriptions/${sub.id}/reminders`, "GET", undefined, { cookie })
      ).json();
      expect(
        afterPay.jobs.filter((j: { status: string }) => j.status === "pending"),
      ).toHaveLength(1);
      expect(
        afterPay.jobs.find((j: { status: string }) => j.status === "pending").targetDate,
      ).toBe("2028-02-25");

      // Multi-offsets (C-21-ready) creates 3 jobs for 2028-02-25
      const multi = await call(
        `/subscriptions/${sub.id}/reminders`,
        "PUT",
        { reminderOffsets: [14, 7, 1] },
        { cookie },
      );
      expect(multi.status).toBe(200);
      expect(
        (
          await call(
            `/subscriptions/${sub.id}/reminders`,
            "PUT",
            { enabled: false, offsets: [2] },
            { cookie },
          )
        ).status,
      ).toBe(400);
      const afterMulti = await (
        await call(`/subscriptions/${sub.id}/reminders`, "GET", undefined, { cookie })
      ).json();
      expect(
        afterMulti.jobs
          .filter((j: { status: string }) => j.status === "pending")
          .map((j: { daysBefore: number }) => j.daysBefore)
          .sort((a: number, b: number) => b - a),
      ).toEqual([14, 7, 1]);

      // Per-bill off switch cancels pending reminders
      expect(
        (
          await call(
            `/subscriptions/${sub.id}/reminders`,
            "PUT",
            { remindersEnabled: false },
            { cookie },
          )
        ).status,
      ).toBe(200);
      const afterBillOff = await (
        await call(`/subscriptions/${sub.id}/reminders`, "GET", undefined, { cookie })
      ).json();
      expect(
        afterBillOff.jobs.filter((j: { status: string }) => j.status === "pending"),
      ).toHaveLength(0);

      // Re-enable bill, then test account-wide off switch
      await call(`/subscriptions/${sub.id}/reminders`, "PUT", { remindersEnabled: true }, { cookie });
      expect(
        (await call("/me", "PATCH", { remindersEnabled: false }, { cookie })).status,
      ).toBe(200);
      const afterAcctOff = await (
        await call(`/subscriptions/${sub.id}/reminders`, "GET", undefined, { cookie })
      ).json();
      expect(
        afterAcctOff.jobs.filter((j: { status: string }) => j.status === "pending"),
      ).toHaveLength(0);
    } finally {
      await rm(outboxDir, { recursive: true, force: true });
    }
  });

  it("C-20: keeps reminding for custom dates without payments or edits", async () => {
    currentNow = new Date("2028-02-01T00:00:00Z");
    const cookie = await signupAndLogin("custom-reminders@example.test");
    const created = await call(
      "/subscriptions",
      "POST",
      {
        name: "Tuition",
        amountInMinorUnits: 60000,
        currency: "THB",
        cycle: "custom_dates",
        customDates: [
          { month: 3, day: 1, amountInMinorUnits: 10000 },
          { month: 6, day: 1, amountInMinorUnits: 20000 },
          { month: 9, day: 1, amountInMinorUnits: 30000 },
        ],
      },
      { cookie },
    );
    expect(created.status).toBe(201);
    const sub = await created.json();
    const pending = async () => {
      const response = await call(`/subscriptions/${sub.id}/reminders`, "GET", undefined, { cookie });
      expect(response.status).toBe(200);
      const { jobs } = (await response.json()) as {
        jobs: { status: string; targetDate: string; scheduledFor: string }[];
      };
      return jobs
        .filter((job) => job.status === "pending")
        .map(({ targetDate, scheduledFor }) => [targetDate, scheduledFor]);
    };
    const mail: EmailMessage[] = [];
    const run = (at: string) =>
      processDueReminders(pool, async (message) => {
        if (message.to === "custom-reminders@example.test") mail.push(message);
      }, origin, new Date(at));

    expect(await pending()).toEqual([["2028-03-01", "2028-02-27T02:00:00.000Z"]]);
    await run("2028-02-27T02:00:00Z");
    expect(await pending()).toEqual([["2028-06-01", "2028-05-29T02:00:00.000Z"]]);
    await run("2028-02-27T02:00:00Z");
    await run("2028-05-29T02:00:00Z");
    expect(await pending()).toEqual([["2028-09-01", "2028-08-29T02:00:00.000Z"]]);

    // A worker that missed the September window still queues the next year.
    await run("2028-09-02T02:00:00Z");
    expect(await pending()).toEqual([["2029-03-01", "2029-02-26T02:00:00.000Z"]]);
    expect(mail.map(({ text }) => text)).toEqual([
      expect.stringContaining("100.00 THB"),
      expect.stringContaining("200.00 THB"),
    ]);
  });

  it("Logos: validates bill logo refs, enforces auth/rate-limit, blocks SSRF at connect time & redirects, sanitizes SVG, and caches with TTL", async () => {
    const cookie = await signupAndLogin("logos@example.test", "Logo User");

    // Bill logo field validation
    const subRes = await call(
      "/subscriptions",
      "POST",
      {
        name: "Netflix",
        amountInMinorUnits: 34900,
        currency: "THB",
        cycle: "monthly",
        logo: "si:netflix",
      },
      { cookie },
    );
    expect(subRes.status).toBe(201);
    const sub = await subRes.json();
    expect(sub.logo).toBe("si:netflix");

    const updatedLogo = await call(
      `/subscriptions/${sub.id}`,
      "PATCH",
      { logo: "domain:brand.com" },
      { cookie, "if-match": '"1"' },
    );
    expect(updatedLogo.status).toBe(200);
    expect((await updatedLogo.json()).logo).toBe("domain:brand.com");

    const clearedLogo = await call(
      `/subscriptions/${sub.id}`,
      "PATCH",
      { logo: null },
      { cookie, "if-match": '"2"' },
    );
    expect(clearedLogo.status).toBe(200);
    expect((await clearedLogo.json()).logo).toBeNull();

    expect(
      (
        await call(
          `/subscriptions/${sub.id}`,
          "PATCH",
          { logo: "https://evil.com/x.png" },
          { cookie, "if-match": '"3"' },
        )
      ).status,
    ).toBe(400);

    // Unauthenticated logo proxy request -> 401
    expect((await call("/logos?domain=brand.com", "GET")).status).toBe(401);

    // Invalid domains -> 400
    for (const bad of ["", "localhost", "127.0.0.1", "foo.local", "https://brand.com"]) {
      expect(
        (
          await call(`/logos?domain=${encodeURIComponent(bad)}`, "GET", undefined, {
            cookie,
          })
        ).status,
        bad,
      ).toBe(400);
    }

    // SSRF blocks at connect time: private, loopback, link-local, IPv6, IPv4-mapped IPv6
    const ssrfCases: [string, { address: string; family: 4 | 6 }[]][] = [
      ["ssrf-loopback.com", [{ address: "127.0.0.1", family: 4 }]],
      ["ssrf-private10.com", [{ address: "10.0.0.5", family: 4 }]],
      ["ssrf-private192.com", [{ address: "192.168.1.10", family: 4 }]],
      ["ssrf-metadata.com", [{ address: "169.254.169.254", family: 4 }]],
      ["ssrf-v6loop.com", [{ address: "::1", family: 6 }]],
      ["ssrf-v6link.com", [{ address: "fe80::1", family: 6 }]],
      ["ssrf-v4mapped.com", [{ address: "::ffff:127.0.0.1", family: 6 }]],
    ];
    for (const [host, addrs] of ssrfCases) {
      dnsRecords.set(host, addrs);
      const res = await call(`/logos?domain=${host}`, "GET", undefined, { cookie });
      expect(res.status, host).toBe(403);
    }
    expect(upstreamHits).toBe(0);

    // Redirect to HTTP -> 403 SSRF blocked
    expect(
      (await call("/logos?domain=redirect-http.com", "GET", undefined, { cookie })).status,
    ).toBe(403);

    // Redirect to domain resolving to private IP -> re-checked after redirect -> 403
    dnsRecords.set("private-target.com", [{ address: "10.1.2.3", family: 4 }]);
    expect(
      (await call("/logos?domain=redirect-private.com", "GET", undefined, { cookie })).status,
    ).toBe(403);

    // Too many redirects (>3) -> 404 logo_too_many_redirects
    const loopRes = await call("/logos?domain=redirect-loop.com", "GET", undefined, { cookie });
    expect(loopRes.status).toBe(404);
    expect(await loopRes.json()).toEqual({ error: "logo_too_many_redirects" });

    // Oversized (>200 KB) -> 404 logo_too_large
    const bigRes = await call("/logos?domain=oversized.com", "GET", undefined, { cookie });
    expect(bigRes.status).toBe(404);
    expect(await bigRes.json()).toEqual({ error: "logo_too_large" });

    // Non-image HTML -> 404
    const htmlRes = await call("/logos?domain=html-only.com", "GET", undefined, { cookie });
    expect(htmlRes.status).toBe(404);

    // Timeout (>600ms in test config) -> 404 logo_timeout
    const slowRes = await call("/logos?domain=slow.com", "GET", undefined, { cookie });
    expect(slowRes.status).toBe(404);
    expect(await slowRes.json()).toEqual({ error: "logo_timeout" });

    // Valid PNG logo fetched, cached in DB, served with long Cache-Control & ETag
    upstreamHits = 0;
    const firstLogo = await call("/logos?domain=brand.com", "GET", undefined, { cookie });
    expect(firstLogo.status).toBe(200);
    expect(firstLogo.headers.get("content-type")).toBe("image/png");
    expect(firstLogo.headers.get("cache-control")).toContain("max-age=604800");
    expect(firstLogo.headers.get("x-content-type-options")).toBe("nosniff");
    const etag = firstLogo.headers.get("etag")!;
    expect(Buffer.from(await firstLogo.arrayBuffer())).toEqual(VALID_PNG);
    expect(upstreamHits).toBe(1);

    // Second request served from DB cache without touching upstream
    const cachedLogo = await call("/logos?domain=brand.com", "GET", undefined, { cookie });
    expect(cachedLogo.status).toBe(200);
    expect(upstreamHits).toBe(1);

    // Conditional request with matching ETag -> 304
    const notMod = await call("/logos?domain=brand.com", "GET", undefined, {
      cookie,
      "if-none-match": etag,
    });
    expect(notMod.status).toBe(304);

    // Safe HTTPS redirect to public IP succeeds
    const redirOk = await call("/logos?domain=redirect-ok.com", "GET", undefined, { cookie });
    expect(redirOk.status).toBe(200);
    expect(Buffer.from(await redirOk.arrayBuffer())).toEqual(VALID_PNG);

    // SVG is sanitized before caching and serving
    const svgRes = await call("/logos?domain=svgbrand.com", "GET", undefined, { cookie });
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get("content-type")).toContain("image/svg+xml");
    expect(svgRes.headers.get("content-security-policy")).toContain("sandbox");
    const svgText = await svgRes.text();
    expect(svgText).toContain("<path");
    expect(svgText).not.toContain("script");
    expect(svgText).not.toContain("onload");

    // Advance clock past TTL (60s in test config) -> cache expires and re-fetches
    const hitsBeforeExpiry = upstreamHits;
    currentNow = new Date(currentNow.getTime() + 120_000);
    const refetched = await call("/logos?domain=brand.com", "GET", undefined, { cookie });
    expect(refetched.status).toBe(200);
    expect(upstreamHits).toBe(hitsBeforeExpiry + 1);

    // Rate limiting kicks in (limit is 25/window in test config)
    const freshCookie = await signupAndLogin("logo-rate@example.test", "Rate User");
    let got429 = false;
    for (let i = 0; i < 30; i++) {
      const r = await call("/logos?domain=brand.com", "GET", undefined, {
        cookie: freshCookie,
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
      expect(r.status).toBe(200);
    }
    expect(got429).toBe(true);
  });
});
