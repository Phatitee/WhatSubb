import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { INestApplication } from "@nestjs/common";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { createApi } from "../../../apps/api/src/api";
import type { ApiOptions } from "../../../apps/api/src/shared";

// The real API on a throwaway PostgreSQL container, with a fixed clock and synthetic accounts.
export interface TestApi {
  db: StartedPostgreSqlContainer;
  pool: Pool;
  app: INestApplication;
  base: string;
  origin: string;
  now: Date;
}

export async function startApi(
  now: string,
  options: Pick<ApiOptions, "receiptOcr" | "discovery"> = {},
): Promise<TestApi & { inbox: Map<string, string> }> {
  const origin = "https://whatsubb.example.test";
  const inbox = new Map<string, string>();
  const db = await new PostgreSqlContainer("postgres:16-alpine").start();
  const databaseUrl = db.getConnectionUri();
  await runner({
    databaseUrl,
    dir: resolve("apps/api/db/migrations"),
    migrationsTable: "pgmigrations",
    direction: "up",
    log: () => {},
  });
  const pool = new Pool({ connectionString: databaseUrl });
  const api = { db, pool, origin, inbox, now: new Date(now) } as TestApi & { inbox: Map<string, string> };
  api.app = await createApi({
    pool,
    origin,
    now: () => new Date(api.now.getTime()),
    sendCode: async (email, code) => {
      inbox.set(email, code);
    },
    ...options,
  });
  await api.app.listen(0, "127.0.0.1");
  api.base = (await api.app.getUrl()) + "/api/v1";
  return api;
}

export async function stopApi(api: TestApi | undefined): Promise<void> {
  await api?.app.close();
  await api?.pool.end();
  await api?.db.stop();
}

export function call(
  api: TestApi,
  path: string,
  method = "GET",
  body?: object,
  cookie?: string,
): Promise<Response> {
  return fetch(api.base + path, {
    method,
    redirect: "manual",
    headers: { origin: api.origin, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function json<T>(res: Response, status = 200): Promise<T> {
  const text = await res.text();
  assert.equal(res.status, status, `Expected ${status}, got ${res.status}: ${text}`);
  return JSON.parse(text) as T;
}

export async function signUp(api: TestApi & { inbox: Map<string, string> }, email: string): Promise<string> {
  const res = await call(api, "/auth/signup", "POST", {
    name: "Tester", email, password: "bdd-password-123", consent: true,
  });
  assert.equal(res.status, 202);
  const verify = await call(
    api, "/auth/verify-email", "POST", { email, code: api.inbox.get(email) },
    res.headers.get("set-cookie")!.split(";")[0],
  );
  assert.equal(verify.status, 204);
  return verify.headers.get("set-cookie")!.split(";")[0];
}
