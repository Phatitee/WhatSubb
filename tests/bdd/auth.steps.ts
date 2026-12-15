import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { After, Before, Given, Then, When, type IWorld } from "@cucumber/cucumber";
import type { INestApplication } from "@nestjs/common";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { createApi } from "../../apps/api/src/api";
import { AppHeader } from "../../components/app-header";
import type { AccountProfile } from "../../lib/tracker-api";

interface AuthWorld extends IWorld {
  db?: StartedPostgreSqlContainer;
  pool?: Pool;
  app?: INestApplication;
  base?: string;
  origin?: string;
  inbox?: Map<string, string>;
  sessionCookie?: string;
  pendingCookie?: string;
}

Before({ tags: "@C-16", timeout: 120_000 }, async function (this: AuthWorld) {
  this.origin = "https://whatsubb.example.test";
  this.inbox = new Map<string, string>();
  this.db = await new PostgreSqlContainer("postgres:16-alpine").start();
  const databaseUrl = this.db.getConnectionUri();
  await runner({
    databaseUrl,
    dir: resolve("apps/api/db/migrations"),
    migrationsTable: "pgmigrations",
    direction: "up",
    log: () => {},
  });
  this.pool = new Pool({ connectionString: databaseUrl });
  this.app = await createApi({
    pool: this.pool,
    origin: this.origin,
    sendCode: async (email, code) => {
      this.inbox!.set(email, code);
    },
  });
  await this.app.listen(0, "127.0.0.1");
  this.base = (await this.app.getUrl()) + "/api/v1";
});

After({ tags: "@C-16", timeout: 30_000 }, async function (this: AuthWorld) {
  await this.app?.close();
  await this.pool?.end();
  await this.db?.stop();
});

Given(
  "a visitor {string} signs up with {string} and password {string}",
  async function (this: AuthWorld, name: string, email: string, password: string) {
    const res = await fetch(this.base + "/auth/signup", {
      method: "POST",
      headers: {
        origin: this.origin!,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name, email, password, consent: true }),
    });
    assert.equal(res.status, 202);
    const pending = (res.headers.get("set-cookie") ?? "").match(/__Host-whatsubb-pending=[^;]+/);
    assert(pending, "expected pending sign-up cookie");
    this.pendingCookie = pending[0];
    assert.deepEqual(await res.json(), { accepted: true });
    assert.match(this.inbox!.get(email) ?? "", /^\d{6}$/);
  },
);

When(
  "{string} verifies her email with the 6-digit code sent to {string}",
  async function (this: AuthWorld, _name: string, email: string) {
    const code = this.inbox!.get(email);
    assert(code, "expected a 6-digit code in mocked inbox");
    const res = await fetch(this.base + "/auth/verify-email", {
      method: "POST",
      headers: {
        origin: this.origin!,
        "content-type": "application/json",
        cookie: this.pendingCookie!,
      },
      body: JSON.stringify({ email, code }),
    });
    assert.equal(res.status, 204);
    const setCookie = res.headers.get("set-cookie") ?? "";
    const match = setCookie.match(/__Host-whatsubb=[^;]+/);
    assert(match, "expected session cookie after verification");
    this.sessionCookie = match[0];
  },
);

Then(
  "she is signed in and the {string} header shows {string}",
  async function (this: AuthWorld, route: string, expectedName: string) {
    assert.equal(route, "/app/");
    const res = await fetch(this.base + "/me", {
      headers: { cookie: this.sessionCookie! },
    });
    assert.equal(res.status, 200);
    const me = (await res.json()) as AccountProfile;
    assert.equal(me.name, expectedName);
    assert.equal(me.emailVerified, true);

    const headerHtml = renderToStaticMarkup(
      createElement(AppHeader, { account: me, onLogout: () => {} }),
    );
    assert(
      headerHtml.includes(expectedName),
      `expected /app/ header to show "${expectedName}", got: ${headerHtml}`,
    );
  },
);
