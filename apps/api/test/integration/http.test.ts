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
const defaultPassword = "tracker-password-1";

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
  const verify = await call("/auth/verify-email", "POST", { email, code }, {
    cookie: signup.headers.get("set-cookie")!.split(";")[0],
  });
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
    inbox.clear();
    await pool.query("TRUNCATE login_rate_limits");
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.stop();
  }, 30000);

  it("consumes a valid verification code once under concurrency and enforces Origin on mutations", async () => {
    const email = "verify@example.test";
    const signup = await call("/auth/signup", "POST", {
      name: "Verify User",
      email,
      password: defaultPassword,
      consent: true,
    });
    const pending = signup.headers.get("set-cookie")!.split(";")[0];
    const code = inbox.get(email)!;
    const verify = () =>
      call("/auth/verify-email", "POST", { email, code }, { cookie: pending });
    const attempts = await Promise.all([verify(), verify()]);
    expect(attempts.map((r) => r.status).sort()).toEqual([204, 401]);
    const setCookie = attempts.find((r) => r.status === 204)!.headers.get("set-cookie")!;
    for (const flag of ["HttpOnly", "Secure", "SameSite=Lax"])
      expect(setCookie).toContain(flag);
    const cookie = setCookie.split(";")[0];
    expect(
      await (await call("/me", "GET", undefined, { cookie })).json(),
    ).toMatchObject({ email, name: "Verify User", emailVerified: true, timezone: "Asia/Bangkok" });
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
  });

  it("keeps Tracker records private and rejects concurrent stale changes", async () => {
    const a = await signupAndLogin("a@example.test", "Alice");
    const otherDevice = await loginExisting("a@example.test");
    const b = await signupAndLogin("b@example.test", "Bob");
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
    const cookie = await signupAndLogin("validation@example.test", "Val");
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
});
