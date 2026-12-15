import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "../../src/api";

let db: StartedPostgreSqlContainer;
let pool: Pool;
let app: INestApplication;
let base: string;
const origin = "https://whatsubb.example.test";

let currentTime = new Date("2026-12-15T10:00:00.000Z");
const sentEmails: { email: string; code: string; purpose?: string }[] = [];
const googleUsers = new Map<
  string,
  { sub: string; email: string; email_verified: boolean; name: string }
>();
const tokenExchanges: { redirectUri: string; code: string }[] = [];
let failDelivery = false;

const mockGoogleFetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url === "https://oauth2.googleapis.com/token") {
    const params = new URLSearchParams(String(init?.body ?? ""));
    const code = params.get("code") ?? "";
    const redirectUri = params.get("redirect_uri") ?? "";
    tokenExchanges.push({ code, redirectUri });
    if (!googleUsers.has(code)) {
      return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    }
    return new Response(JSON.stringify({ access_token: "tok-" + code }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
    const auth =
      init?.headers instanceof Headers
        ? init.headers.get("authorization")
        : (init?.headers as Record<string, string> | undefined)?.Authorization ??
          (init?.headers as Record<string, string> | undefined)?.authorization;
    const code = (auth ?? "").replace(/^Bearer tok-/, "");
    const user = googleUsers.get(code);
    if (!user) return new Response("{}", { status: 401 });
    return new Response(JSON.stringify(user), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  throw new Error("Unexpected external fetch: " + url);
}) as unknown as typeof fetch;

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

function sessionCookieFrom(res: Response) {
  const raw = res.headers.get("set-cookie");
  if (!raw) return null;
  const match = raw.match(/__Host-whatsubb=[^;]+/);
  return match ? match[0] : null;
}

describe("C-16 Auth API (password, email verification, reset, logout)", () => {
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
      now: () => new Date(currentTime.getTime()),
      sendCode: async (email, code, purpose) => {
        sentEmails.push({ email, code, purpose });
        if (failDelivery) throw new Error("synthetic mail outage");
      },
      google: {
        clientId: "test-google-client-id",
        clientSecret: "test-google-client-secret",
        fetchImpl: mockGoogleFetch,
      },
    });
    await app.listen(0, "127.0.0.1");
    base = (await app.getUrl()) + "/api/v1";
  }, 120_000);

  beforeEach(async () => {
    currentTime = new Date("2026-12-15T10:00:00.000Z");
    sentEmails.length = 0;
    googleUsers.clear();
    tokenExchanges.length = 0;
    failDelivery = false;
    await pool.query(
      "TRUNCATE login_rate_limits, auth_codes, oauth_states, sessions, accounts CASCADE",
    );
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.stop();
  }, 30_000);

  it("Row 1 & 12: signing up sends a 6-digit verification code, does not sign in, and hashes password with scrypt", async () => {
    const res = await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "ploy@example.test",
      password: "correct-horse",
      consent: true,
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: true });
    expect(sessionCookieFrom(res)).toBeNull();
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].email).toBe("ploy@example.test");
    expect(sentEmails[0].code).toMatch(/^\d{6}$/);

    const { rows } = await pool.query(
      "SELECT display_name, password_hash, email_verified FROM accounts WHERE email = $1",
      ["ploy@example.test"],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].display_name).toBe("Ploy");
    expect(rows[0].email_verified).toBe(false);
    expect(rows[0].password_hash).toMatch(/^scrypt\$/);
    expect(rows[0].password_hash).not.toContain("correct-horse");
  });

  it("Row 2: a password shorter than 8 characters is refused with 400 and creates no account", async () => {
    const res = await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "short@example.test",
      password: "short7c",
      consent: true,
    });
    expect(res.status).toBe(400);
    expect(
      (await pool.query("SELECT 1 FROM accounts WHERE email = $1", ["short@example.test"])).rowCount,
    ).toBe(0);
  });

  it("Row 3: sign up without consent is refused with 400 and creates no account", async () => {
    const res = await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "noconsent@example.test",
      password: "correct-horse",
      consent: false,
    });
    expect(res.status).toBe(400);
    expect(
      (await pool.query("SELECT 1 FROM accounts WHERE email = $1", ["noconsent@example.test"])).rowCount,
    ).toBe(0);
  });

  it("Row 4: signing up with an existing verified email looks the same and changes nothing", async () => {
    await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "ploy@example.test",
      password: "correct-horse",
      consent: true,
    });
    await call("/auth/verify-email", "POST", {
      email: "ploy@example.test",
      code: sentEmails[0].code,
    });
    const res = await call("/auth/signup", "POST", {
      name: "Other",
      email: "PLOY@example.test",
      password: "another-password",
      consent: true,
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: true });
    expect(sessionCookieFrom(res)).toBeNull();
    expect(sentEmails).toHaveLength(1);
    const { rows } = await pool.query("SELECT display_name FROM accounts");
    expect(rows).toEqual([{ display_name: "Ploy" }]);
    expect(
      (await call("/auth/login", "POST", { email: "ploy@example.test", password: "another-password" }))
        .status,
    ).toBe(401);
    expect(
      (await call("/auth/login", "POST", { email: "ploy@example.test", password: "correct-horse" }))
        .status,
    ).toBe(204);
  });

  it("Row 4: signing up again for an unverified email sends a fresh code that applies the newer name and password", async () => {
    await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "ploy@example.test",
      password: "first-password",
      consent: true,
    });
    const res = await call("/auth/signup", "POST", {
      name: "Ploy Again",
      email: "ploy@example.test",
      password: "second-password",
      consent: true,
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: true });
    expect(sentEmails).toHaveLength(2);
    const verify = await call("/auth/verify-email", "POST", {
      email: "ploy@example.test",
      code: sentEmails[1].code,
    });
    expect(verify.status).toBe(204);
    const me = await (
      await call("/me", "GET", undefined, { cookie: sessionCookieFrom(verify)! })
    ).json();
    expect(me).toMatchObject({ name: "Ploy Again", emailVerified: true });
    expect(
      (await call("/auth/login", "POST", { email: "ploy@example.test", password: "second-password" }))
        .status,
    ).toBe(204);
    expect(
      (await call("/auth/login", "POST", { email: "ploy@example.test", password: "first-password" }))
        .status,
    ).toBe(401);
  });

  async function signUp(name: string, password: string) {
    const res = await call("/auth/signup", "POST", {
      name,
      email: "victim@example.test",
      password,
      consent: true,
    });
    expect(res.status).toBe(202);
    return sentEmails[sentEmails.length - 1].code;
  }

  async function expectVictimOwnsAccount(victimCode: string) {
    const verify = await call("/auth/verify-email", "POST", {
      email: "victim@example.test",
      code: victimCode,
    });
    expect(verify.status).toBe(204);
    const me = await (
      await call("/me", "GET", undefined, { cookie: sessionCookieFrom(verify)! })
    ).json();
    expect(me).toMatchObject({ name: "Victim", emailVerified: true });
    expect(
      (await call("/auth/login", "POST", { email: "victim@example.test", password: "victim-password" }))
        .status,
    ).toBe(204);
    expect(
      (await call("/auth/login", "POST", { email: "victim@example.test", password: "attacker-password" }))
        .status,
    ).toBe(401);
  }

  it("a password chosen by someone who pre-registered the email stops working once the owner signs up and verifies", async () => {
    await signUp("Attacker", "attacker-password");
    const victimCode = await signUp("Victim", "victim-password");
    await expectVictimOwnsAccount(victimCode);
  });

  it("a signup posted after the owner's cannot swap in another password before the owner verifies", async () => {
    const victimCode = await signUp("Victim", "victim-password");
    currentTime = new Date(currentTime.getTime() + 3 * 60 * 1000);
    await signUp("Attacker", "attacker-password");
    await expectVictimOwnsAccount(victimCode);
  });

  it("signing in to an unverified account checks the password of the latest signup", async () => {
    await signUp("Attacker", "attacker-password");
    await signUp("Victim", "victim-password");
    const attacker = await call("/auth/login", "POST", {
      email: "victim@example.test",
      password: "attacker-password",
    });
    expect(attacker.status).toBe(401);
    expect(sentEmails).toHaveLength(2);
    const victim = await call("/auth/login", "POST", {
      email: "victim@example.test",
      password: "victim-password",
    });
    expect(victim.status).toBe(403);
    expect(sentEmails).toHaveLength(3);
    await expectVictimOwnsAccount(sentEmails[2].code);
  });

  it("code emails are answered with 202 even when delivery fails, and the undelivered code is discarded", async () => {
    await pool.query(
      "INSERT INTO accounts (email, email_verified_at, email_verified) VALUES ($1, $2, true)",
      ["ploy@example.test", currentTime],
    );
    failDelivery = true;
    const known = await call("/auth/forgot-password", "POST", { email: "ploy@example.test" });
    const unknown = await call("/auth/forgot-password", "POST", { email: "nobody@example.test" });
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(await known.json()).toEqual(await unknown.json());
    expect(sentEmails).toHaveLength(1);
    await vi.waitFor(async () => {
      expect((await pool.query("SELECT 1 FROM auth_codes")).rowCount).toBe(0);
    });
  });

  it("Row 5: the right 6-digit code verifies the email and signs in", async () => {
    await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "ploy@example.test",
      password: "correct-horse",
      consent: true,
    });
    const code = sentEmails[0].code;
    const verifyRes = await call("/auth/verify-email", "POST", {
      email: "ploy@example.test",
      code,
    });
    expect(verifyRes.status).toBe(204);
    const setCookie = verifyRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("__Host-whatsubb=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Max-Age=2592000");

    const cookie = sessionCookieFrom(verifyRes)!;
    const meRes = await call("/me", "GET", undefined, { cookie });
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toMatchObject({
      email: "ploy@example.test",
      name: "Ploy",
      emailVerified: true,
    });
  });

  it("Row 6: a used or expired code is refused with 401 both times", async () => {
    await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "ploy@example.test",
      password: "correct-horse",
      consent: true,
    });
    const code1 = sentEmails[0].code;
    const first = await call("/auth/verify-email", "POST", {
      email: "ploy@example.test",
      code: code1,
    });
    expect(first.status).toBe(204);
    const replay = await call("/auth/verify-email", "POST", {
      email: "ploy@example.test",
      code: code1,
    });
    expect(replay.status).toBe(401);

    await call("/auth/signup", "POST", {
      name: "Nid",
      email: "nid@example.test",
      password: "correct-horse",
      consent: true,
    });
    const code2 = sentEmails[1].code;
    currentTime = new Date(currentTime.getTime() + 10 * 60 * 1000 + 1000);
    const expired = await call("/auth/verify-email", "POST", {
      email: "nid@example.test",
      code: code2,
    });
    expect(expired.status).toBe(401);
  });

  it("Row 7 & 8 & 15: right password signs in verified account, wrong password or unknown email gives 401 invalid_credentials, logout ends session", async () => {
    await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "ploy@example.test",
      password: "correct-horse",
      consent: true,
    });
    await call("/auth/verify-email", "POST", {
      email: "ploy@example.test",
      code: sentEmails[0].code,
    });

    const wrongPw = await call("/auth/login", "POST", {
      email: "ploy@example.test",
      password: "wrong-password",
    });
    expect(wrongPw.status).toBe(401);
    expect(await wrongPw.json()).toEqual({ error: "invalid_credentials" });

    const nobody = await call("/auth/login", "POST", {
      email: "nobody@example.test",
      password: "correct-horse",
    });
    expect(nobody.status).toBe(401);
    expect(await nobody.json()).toEqual({ error: "invalid_credentials" });

    const ok = await call("/auth/login", "POST", {
      email: "ploy@example.test",
      password: "correct-horse",
    });
    expect(ok.status).toBe(204);
    const cookie = sessionCookieFrom(ok)!;
    expect(cookie).toBeTruthy();

    const logoutRes = await call("/auth/logout", "POST", {}, { cookie });
    expect(logoutRes.status).toBe(204);
    const meAfter = await call("/me", "GET", undefined, { cookie });
    expect(meAfter.status).toBe(401);
  });

  it("Row 9: the 6th failed sign-in within 15 minutes is blocked with 429", async () => {
    await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "ploy@example.test",
      password: "correct-horse",
      consent: true,
    });
    await call("/auth/verify-email", "POST", {
      email: "ploy@example.test",
      code: sentEmails[0].code,
    });

    for (let i = 0; i < 5; i++) {
      const res = await call("/auth/login", "POST", {
        email: "ploy@example.test",
        password: "wrong-" + i,
      });
      expect(res.status).toBe(401);
    }
    const sixth = await call("/auth/login", "POST", {
      email: "ploy@example.test",
      password: "wrong-5",
    });
    expect(sixth.status).toBe(429);
  });

  it("Row 9: parallel wrong sign-ins cannot exceed 5 attempts in 15 minutes", async () => {
    await pool.query(
      "INSERT INTO accounts (email, email_verified_at, email_verified) VALUES ($1, $2, true)",
      ["ploy@example.test", currentTime],
    );
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        call("/auth/login", "POST", { email: "ploy@example.test", password: "guess-" + i }),
      ),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(7);
  });

  it("successful sign-ins do not use up the failed sign-in allowance", async () => {
    await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "ploy@example.test",
      password: "correct-horse",
      consent: true,
    });
    await call("/auth/verify-email", "POST", {
      email: "ploy@example.test",
      code: sentEmails[0].code,
    });
    for (let i = 0; i < 8; i++) {
      const res = await call("/auth/login", "POST", {
        email: "ploy@example.test",
        password: "correct-horse",
      });
      expect(res.status).toBe(204);
    }
  });

  it("Row 10: signing in to an unverified account sends a new code and returns 403 verification_required", async () => {
    await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "ploy@example.test",
      password: "correct-horse",
      consent: true,
    });
    expect(sentEmails).toHaveLength(1);

    const res = await call("/auth/login", "POST", {
      email: "ploy@example.test",
      password: "correct-horse",
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "verification_required" });
    expect(sessionCookieFrom(res)).toBeNull();
    expect(sentEmails).toHaveLength(2);
    expect(sentEmails[1].code).toMatch(/^\d{6}$/);
  });

  it("Row 11: resetting the password signs in, ends other sessions, and invalidates old password", async () => {
    await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "ploy@example.test",
      password: "correct-horse",
      consent: true,
    });
    const verifyRes = await call("/auth/verify-email", "POST", {
      email: "ploy@example.test",
      code: sentEmails[0].code,
    });
    const oldCookie = sessionCookieFrom(verifyRes)!;

    const forgotRes = await call("/auth/forgot-password", "POST", {
      email: "ploy@example.test",
    });
    expect(forgotRes.status).toBe(202);
    expect(await forgotRes.json()).toEqual({ accepted: true });
    const resetCode = sentEmails[1].code;

    const resetRes = await call("/auth/reset-password", "POST", {
      email: "ploy@example.test",
      code: resetCode,
      password: "new-horse-9",
    });
    expect(resetRes.status).toBe(204);
    const newCookie = sessionCookieFrom(resetRes)!;
    expect(newCookie).toBeTruthy();

    expect((await call("/me", "GET", undefined, { cookie: oldCookie })).status).toBe(401);
    expect((await call("/me", "GET", undefined, { cookie: newCookie })).status).toBe(200);
    expect(
      (
        await call("/auth/login", "POST", {
          email: "ploy@example.test",
          password: "correct-horse",
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await call("/auth/login", "POST", {
          email: "ploy@example.test",
          password: "new-horse-9",
        })
      ).status,
    ).toBe(204);
  });

  it("AC 7: legacy email-code-only account without password can recover via forgot password", async () => {
    await pool.query(
      "INSERT INTO accounts (email, email_verified_at, email_verified) VALUES ($1, $2, true)",
      ["legacy@example.test", currentTime],
    );
    expect(
      (
        await call("/auth/login", "POST", {
          email: "legacy@example.test",
          password: "any-password",
        })
      ).status,
    ).toBe(401);
    const forgot = await call("/auth/forgot-password", "POST", {
      email: "legacy@example.test",
    });
    expect(forgot.status).toBe(202);
    const reset = await call("/auth/reset-password", "POST", {
      email: "legacy@example.test",
      code: sentEmails[0].code,
      password: "recovered-pw-1",
    });
    expect(reset.status).toBe(204);
    const cookie = sessionCookieFrom(reset)!;
    const me = await (await call("/me", "GET", undefined, { cookie })).json();
    expect(me).toMatchObject({
      email: "legacy@example.test",
      emailVerified: true,
    });
  });

  it("Row 13: Google links to an existing account with the same email and creates a verified new account for a new email", async () => {
    await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "ploy@example.test",
      password: "correct-horse",
      consent: true,
    });
    const existingId = (
      await pool.query<{ id: string }>(
        "SELECT id FROM accounts WHERE email = $1",
        ["ploy@example.test"],
      )
    ).rows[0].id;

    googleUsers.set("code-ploy", {
      sub: "google-sub-ploy",
      email: "ploy@example.test",
      email_verified: true,
      name: "Ploy Google",
    });
    const start1 = await fetch(base + "/auth/google", { redirect: "manual" });
    expect(start1.status).toBe(302);
    const location1 = new URL(start1.headers.get("location")!);
    expect(location1.origin).toBe("https://accounts.google.com");
    expect(location1.searchParams.get("redirect_uri")).toBe(
      origin + "/api/v1/auth/google/callback",
    );
    const state1 = location1.searchParams.get("state")!;
    const oauthCookie1 = start1.headers
      .get("set-cookie")!
      .match(/__Host-whatsubb-oauth=[^;]+/)![0];

    const cb1 = await fetch(
      `${base}/auth/google/callback?code=code-ploy&state=${encodeURIComponent(state1)}`,
      { redirect: "manual", headers: { cookie: oauthCookie1 } },
    );
    expect(cb1.status).toBe(302);
    expect(cb1.headers.get("location")).toBe("/app/");
    const session1 = sessionCookieFrom(cb1)!;
    expect(session1).toBeTruthy();
    const me1 = await (await call("/me", "GET", undefined, { cookie: session1 })).json();
    expect(me1).toMatchObject({
      id: existingId,
      email: "ploy@example.test",
      name: "Ploy",
      emailVerified: true,
    });
    expect(
      (await call("/auth/login", "POST", { email: "ploy@example.test", password: "correct-horse" }))
        .status,
    ).toBe(401);
    expect(tokenExchanges[0].redirectUri).toBe(
      origin + "/api/v1/auth/google/callback",
    );

    googleUsers.set("code-new", {
      sub: "google-sub-new",
      email: "new@example.test",
      email_verified: true,
      name: "New User",
    });
    const start2 = await fetch(base + "/auth/google", { redirect: "manual" });
    const state2 = new URL(start2.headers.get("location")!).searchParams.get("state")!;
    const oauthCookie2 = start2.headers
      .get("set-cookie")!
      .match(/__Host-whatsubb-oauth=[^;]+/)![0];

    const cb2 = await fetch(
      `${base}/auth/google/callback?code=code-new&state=${encodeURIComponent(state2)}`,
      { redirect: "manual", headers: { cookie: oauthCookie2 } },
    );
    expect(cb2.status).toBe(302);
    const session2 = sessionCookieFrom(cb2)!;
    const me2 = await (await call("/me", "GET", undefined, { cookie: session2 })).json();
    expect(me2).toMatchObject({
      email: "new@example.test",
      name: "New User",
      emailVerified: true,
    });
    expect(me2.id).not.toBe(existingId);
  });

  it("Row 14: a Google callback with a mismatched state is refused with 400 and no session cookie", async () => {
    const start = await fetch(base + "/auth/google", { redirect: "manual" });
    expect(start.status).toBe(302);
    const oauthCookie = start.headers
      .get("set-cookie")!
      .match(/__Host-whatsubb-oauth=[^;]+/)![0];

    const bad = await fetch(
      `${base}/auth/google/callback?code=code-ploy&state=wrong-state`,
      { redirect: "manual", headers: { cookie: oauthCookie } },
    );
    expect(bad.status).toBe(400);
    expect(sessionCookieFrom(bad)).toBeNull();
  });

  it("a Google callback that fails after a valid state returns to the sign-in page with google_failed", async () => {
    for (const query of ["code=unknown-code", ""]) {
      const start = await fetch(base + "/auth/google", { redirect: "manual" });
      const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
      const oauthCookie = start.headers
        .get("set-cookie")!
        .match(/__Host-whatsubb-oauth=[^;]+/)![0];
      const res = await fetch(
        `${base}/auth/google/callback?${query}&state=${encodeURIComponent(state)}`,
        { redirect: "manual", headers: { cookie: oauthCookie } },
      );
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/login/?error=google_failed");
      expect(sessionCookieFrom(res)).toBeNull();
    }
  });

  it("Google linking keeps the password of an already verified account", async () => {
    await call("/auth/signup", "POST", {
      name: "Ploy",
      email: "ploy@example.test",
      password: "correct-horse",
      consent: true,
    });
    await call("/auth/verify-email", "POST", {
      email: "ploy@example.test",
      code: sentEmails[0].code,
    });
    googleUsers.set("code-ploy", {
      sub: "google-sub-ploy",
      email: "ploy@example.test",
      email_verified: true,
      name: "Ploy Google",
    });
    const start = await fetch(base + "/auth/google", { redirect: "manual" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const oauthCookie = start.headers
      .get("set-cookie")!
      .match(/__Host-whatsubb-oauth=[^;]+/)![0];
    const cb = await fetch(
      `${base}/auth/google/callback?code=code-ploy&state=${encodeURIComponent(state)}`,
      { redirect: "manual", headers: { cookie: oauthCookie } },
    );
    expect(cb.headers.get("location")).toBe("/app/");
    expect(
      (await call("/auth/login", "POST", { email: "ploy@example.test", password: "correct-horse" }))
        .status,
    ).toBe(204);
  });
});
