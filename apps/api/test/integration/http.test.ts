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
