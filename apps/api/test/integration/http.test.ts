import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { beforeAll, beforeEach, afterAll, describe, it, expect } from "vitest";
import { createApi } from "../../src/api";

let db: StartedPostgreSqlContainer;
let pool: Pool;
let app: INestApplication;
let base: string;
const origin = "https://whatsubb.example.test";
const inbox = new Map<string, string>();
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
async function requestCode(email: string) {
  const response = await call("/auth/request", "POST", { email });
  expect(response.status).toBe(202);
  return inbox.get(email)!;
}
async function login(email: string) {
  const code = await requestCode(email);
  const response = await call("/auth/verify", "POST", { code });
  expect(response.status).toBe(200);
  return response.headers.get("set-cookie")!.split(";")[0];
}
describe("Identity and Tracker over HTTP", () => {
  beforeAll(async () => {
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
      sendCode: async (email, code) => {
        inbox.set(email, code);
      },
    });
    await app.listen(0, "127.0.0.1");
    base = (await app.getUrl()) + "/api/v1";
  }, 120000);
  beforeEach(async () => {
    await pool.query("TRUNCATE login_rate_limits");
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.stop();
  }, 30000);
  it("accepts email requests without disclosing whether the account exists", async () => {
    const email = "first@example.test";
    const first = await call("/auth/request", "POST", { email });
    expect(first.status).toBe(202);
    await login(email);
    const again = await call("/auth/request", "POST", { email });
    expect(again.status).toBe(202);
    expect(await again.text()).toBe(await first.text());
  });
  it("consumes a valid code once under concurrency, expires old codes, and revokes the session on logout", async () => {
    const email = "verify@example.test";
    const code = await requestCode(email);
    const digest = (await import("node:crypto"))
      .createHash("sha256")
      .update(code)
      .digest("hex");
    expect(
      (
        await pool.query("SELECT digest FROM login_tokens WHERE email=$1", [
          email,
        ])
      ).rows,
    ).toEqual([{ digest }]);
    const verify = () => call("/auth/verify", "POST", { code });
    const attempts = await Promise.all([verify(), verify()]);
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 401]);
    const setCookie = attempts.find((r) => r.ok)!.headers.get("set-cookie")!;
    for (const flag of ["HttpOnly", "Secure", "SameSite=Lax"])
      expect(setCookie).toContain(flag);
    const cookie = setCookie.split(";")[0];
    expect(
      await (await call("/me", "GET", undefined, { cookie })).json(),
    ).toMatchObject({ email, timezone: "Asia/Bangkok" });
    expect(
      (
        await call(
          "/auth/logout",
          "POST",
          {},
          { cookie, origin: "https://other.example.test" },
        )
      ).status,
    ).toBe(403);
    expect((await call("/auth/logout", "POST", {}, { cookie })).status).toBe(
      204,
    );
    expect((await call("/me", "GET", undefined, { cookie })).status).toBe(401);
    const expired = await requestCode(email);
    await pool.query(
      "UPDATE login_tokens SET expires_at=now() WHERE email=$1",
      [email],
    );
    expect((await call("/auth/verify", "POST", { code: expired })).status).toBe(
      401,
    );
  });
  it("keeps Tracker records private and rejects concurrent stale changes", async () => {
    const a = await login("a@example.test");
    const otherDevice = await login("a@example.test");
    const b = await login("b@example.test");
    const input = {
      name: "Music",
      amountInMinorUnits: 13900,
      currency: "THB",
      cycle: "monthly",
    };
    const created = await call("/subscriptions", "POST", input, { cookie: a });
    expect(created.status).toBe(201);
    const item = await created.json();
    const path = "/subscriptions/" + item.id;
    expect(item).toMatchObject({ ...input, version: 1 });
    expect(
      await (
        await call("/subscriptions", "GET", undefined, { cookie: b })
      ).json(),
    ).toEqual([]);
    expect(
      await (
        await call("/subscriptions", "GET", undefined, { cookie: otherDevice })
      ).json(),
    ).toEqual([item]);
    for (const method of ["GET", "PATCH", "DELETE"]) {
      expect(
        (
          await call(
            path,
            method,
            method === "PATCH" ? { name: "Other" } : undefined,
            { cookie: b, "if-match": '"1"' },
          )
        ).status,
      ).toBe(404);
    }
    expect(
      await (await call(path, "GET", undefined, { cookie: a })).json(),
    ).toEqual(item);
    const edit = (cookie: string) =>
      call(
        path,
        "PATCH",
        { amountInMinorUnits: 16900 },
        { cookie, "if-match": '"1"' },
      );
    expect(
      (await Promise.all([edit(a), edit(otherDevice)]))
        .map((r) => r.status)
        .sort(),
    ).toEqual([200, 412]);
    expect((await call(path, "DELETE", undefined, { cookie: a })).status).toBe(
      428,
    );
    expect(
      (await call(path, "DELETE", undefined, { cookie: a, "if-match": '"1"' }))
        .status,
    ).toBe(412);
    expect(
      (await call(path, "DELETE", undefined, { cookie: a, "if-match": '"2"' }))
        .status,
    ).toBe(204);
    expect((await call(path, "GET", undefined, { cookie: a })).status).toBe(
      404,
    );
  });
  it("requires a live session, validates Tracker input and scopes writes to the session", async () => {
    const cookie = await login("validation@example.test");
    const item = {
      name: "Video",
      amountInMinorUnits: 120000,
      currency: "USD",
      cycle: "annual",
      nextBillingDate: "2028-02-29",
      nextBillingDateSource: "user-confirmed",
    };
    expect((await call("/subscriptions", "GET")).status).toBe(401);
    for (const patch of [
      { accountId: "other" },
      { amountInMinorUnits: 1.5 },
      { currency: "JPY" },
      { nextBillingDate: "2027-02-29" },
      { trialEndDate: "2028-03-01" },
      { cycle: "every_n_months", cycleInterval: 1 },
      { cycle: "installments", installmentsTotal: 10, installmentsPaid: 11 },
      { cycle: "custom_dates", customDates: [] },
      { cycle: "monthly", cycleInterval: 3 },
    ]) {
      expect(
        (
          await call(
            "/subscriptions",
            "POST",
            { ...item, ...patch },
            { cookie },
          )
        ).status,
      ).toBe(400);
    }
    const created = await call("/subscriptions", "POST", item, { cookie });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject(item);
    expect(
      (await call("/me", "PATCH", { timezone: "Europe/Paris" }, { cookie }))
        .status,
    ).toBe(200);
    expect(
      await (await call("/me", "GET", undefined, { cookie })).json(),
    ).toMatchObject({ timezone: "Europe/Paris" });
    await pool.query(
      "UPDATE sessions SET expires_at=now() WHERE account_id=(SELECT id FROM accounts WHERE email=$1)",
      ["validation@example.test"],
    );
    expect(
      (await call("/subscriptions", "GET", undefined, { cookie })).status,
    ).toBe(401);
  });
  it("stores and updates all billing cycles and trial dates over HTTP", async () => {
    const cookie = await login("cycles-api@example.test");
    const otherCookie = await login("cycles-api-other@example.test");

    const fixtures = [
      {
        name: "Tutor",
        amountInMinorUnits: 10000,
        currency: "THB",
        cycle: "weekly",
        nextBillingDate: "2026-12-20",
        nextBillingDateSource: "user-confirmed",
      },
      {
        name: "Water filter",
        amountInMinorUnits: 90000,
        currency: "THB",
        cycle: "every_n_months",
        cycleInterval: 3,
      },
      {
        name: "Driver license",
        amountInMinorUnits: 120000,
        currency: "THB",
        cycle: "every_n_years",
        cycleInterval: 5,
      },
      {
        name: "Car insurance 0%",
        amountInMinorUnits: 180000,
        currency: "THB",
        cycle: "installments",
        installmentsTotal: 10,
        installmentsPaid: 2,
        nextBillingDate: "2026-12-25",
        nextBillingDateSource: "user-confirmed",
      },
      {
        name: "Electricity",
        amountInMinorUnits: 150000,
        currency: "THB",
        cycle: "variable",
        variableRecentAmounts: [120000, 150000, 180000],
      },
      {
        name: "Tuition",
        amountInMinorUnits: 3000000,
        currency: "THB",
        cycle: "custom_dates",
        customDates: [
          { month: 5, day: 15, amountInMinorUnits: 1500000 },
          { month: 11, day: 15, amountInMinorUnits: 1500000 },
        ],
      },
      {
        name: "Car repair",
        amountInMinorUnits: 500000,
        currency: "THB",
        cycle: "one_time",
        nextBillingDate: "2026-12-22",
        nextBillingDateSource: "user-confirmed",
      },
      {
        name: "Streaming trial",
        amountInMinorUnits: 34900,
        currency: "THB",
        cycle: "monthly",
        trialEndDate: "2026-12-18",
        nextBillingDate: "2026-12-19",
        nextBillingDateSource: "user-confirmed",
      },
    ];

    const createdItems = [];
    for (const fixture of fixtures) {
      const res = await call("/subscriptions", "POST", fixture, { cookie });
      expect(res.status, fixture.name).toBe(201);
      const body = await res.json();
      expect(body).toMatchObject(fixture);
      createdItems.push(body);
    }

    const listed = await (
      await call("/subscriptions", "GET", undefined, { cookie })
    ).json();
    expect(listed).toEqual(createdItems);
    expect(
      await (
        await call("/subscriptions", "GET", undefined, { cookie: otherCookie })
      ).json(),
    ).toEqual([]);

    const tuition = createdItems.find((row) => row.name === "Tuition");
    const switched = await call(
      "/subscriptions/" + tuition.id,
      "PATCH",
      {
        cycle: "monthly",
        amountInMinorUnits: 250000,
      },
      { cookie, "if-match": '"1"' },
    );
    expect(switched.status).toBe(200);
    const switchedBody = await switched.json();
    expect(switchedBody).toMatchObject({
      cycle: "monthly",
      amountInMinorUnits: 250000,
      customDates: null,
      version: 2,
    });

    const installments = createdItems.find(
      (row) => row.name === "Car insurance 0%",
    );
    const closed = await call(
      "/subscriptions/" + installments.id,
      "PATCH",
      { installmentsPaid: 10 },
      { cookie, "if-match": '"1"' },
    );
    expect(closed.status).toBe(200);
    expect(await closed.json()).toMatchObject({
      installmentsTotal: 10,
      installmentsPaid: 10,
      version: 2,
    });
  });
  it("loads and edits a legacy row whose trial ends after its billing date", async () => {
    const cookie = await login("legacy-trial-api@example.test");
    const seed = await pool.connect();
    let id: string;
    try {
      await seed.query("BEGIN");
      await seed.query(
        "ALTER TABLE subscriptions DISABLE TRIGGER subscriptions_trial_end_before_billing",
      );
      ({
        rows: [{ id }],
      } = await seed.query<{ id: string }>(
        `INSERT INTO subscriptions
           (account_id, name, amount_in_minor_units, currency, cycle,
            next_billing_date, next_billing_date_source, trial_end_date)
         SELECT id, 'Legacy trial', 34900, 'THB', 'monthly',
            DATE '2026-12-10', 'user-confirmed', DATE '2026-12-20'
         FROM accounts WHERE email = 'legacy-trial-api@example.test'
         RETURNING id`,
      ));
      await seed.query(
        "ALTER TABLE subscriptions ENABLE TRIGGER subscriptions_trial_end_before_billing",
      );
      await seed.query("COMMIT");
    } finally {
      seed.release();
    }

    const listed = await call("/subscriptions", "GET", undefined, { cookie });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject([
      { id, nextBillingDate: "2026-12-10", trialEndDate: "2026-12-20" },
    ]);

    const renamed = await call(
      "/subscriptions/" + id,
      "PATCH",
      { name: "Legacy trial renamed", amountInMinorUnits: 39900 },
      { cookie, "if-match": '"1"' },
    );
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({
      name: "Legacy trial renamed",
      amountInMinorUnits: 39900,
      nextBillingDate: "2026-12-10",
      trialEndDate: "2026-12-20",
      version: 2,
    });

    for (const patch of [
      { nextBillingDate: "2026-12-11" },
      { trialEndDate: "2026-12-21" },
    ]) {
      const rejected = await call("/subscriptions/" + id, "PATCH", patch, {
        cookie,
        "if-match": '"2"',
      });
      expect(rejected.status, JSON.stringify(patch)).toBe(400);
    }

    const fixed = await call(
      "/subscriptions/" + id,
      "PATCH",
      { trialEndDate: "2026-12-09" },
      { cookie, "if-match": '"2"' },
    );
    expect(fixed.status).toBe(200);
  });
  it("limits repeated requests by email and by source across addresses", async () => {
    for (let i = 0; i < 5; i++) await requestCode("limited@example.test");
    expect(
      (await call("/auth/request", "POST", { email: "limited@example.test" }))
        .status,
    ).toBe(429);
    let status = 0;
    for (let i = 0; i < 31 && status !== 429; i++)
      status = (
        await call("/auth/request", "POST", {
          email: "source" + i + "@example.test",
        })
      ).status;
    expect(status).toBe(429);
  });
});
