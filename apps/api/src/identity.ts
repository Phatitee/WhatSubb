import {
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Injectable,
  OnApplicationShutdown,
  Patch,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import { isLocale, type Locale } from "../../../lib/i18n";
import { recordDeletionAudit } from "./audit";
import {
  dummyVerifyPassword,
  hashPassword,
  verifyPassword,
} from "./password";
import { syncAccountReminders } from "./reminders";
import {
  API_OPTIONS,
  type ApiOptions,
  type CodePurpose,
  fields,
  transaction,
} from "./shared";

const cookieName = "__Host-whatsubb";
const oauthCookieName = "__Host-whatsubb-oauth";
const pendingCookieName = "__Host-whatsubb-pending";
const cookieOptions = {
  secure: true,
  httpOnly: true,
  sameSite: "lax",
  path: "/",
} as const;

function equalStrings(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
const sessionDays = 30;
const codeExpiryMinutes = 10;
const rateWindowMinutes = 15;

const token = () => randomBytes(32).toString("base64url");
const sixDigitCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const codeDigest = (purpose: CodePurpose, email: string, code: string) =>
  digest(`${purpose}:${email}:${code}`);

export function readCookie(req: Request, name: string): string | null {
  const prefix = name + "=";
  const cookie = req.headers.cookie
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(prefix));
  return cookie ? cookie.slice(prefix.length) : null;
}

function sessionHash(req: Request) {
  const value = readCookie(req, cookieName);
  if (!value) throw new UnauthorizedException();
  return digest(value);
}

function normalizeEmail(raw: unknown): string {
  if (
    typeof raw !== "string" ||
    raw.trim().length > 254 ||
    /[\x00-\x1f\x7f]/.test(raw) ||
    !/^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/.test(raw.trim())
  ) {
    throw new BadRequestException("Invalid email");
  }
  return raw.trim().toLowerCase();
}

function normalizeName(raw: unknown): string {
  if (
    typeof raw !== "string" ||
    /[\x00-\x1f\x7f]/.test(raw) ||
    !raw.trim() ||
    raw.trim().length > 120
  ) {
    throw new BadRequestException("Invalid name");
  }
  return raw.trim();
}

function validateNewPassword(raw: unknown): string {
  if (typeof raw !== "string" || raw.length < 8 || raw.length > 256) {
    throw new BadRequestException("Invalid password");
  }
  return raw;
}

function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? "unknown";
}

function addMinutes(base: Date, minutes: number): Date {
  return new Date(base.getTime() + minutes * 60_000);
}

function addDays(base: Date, days: number): Date {
  return new Date(base.getTime() + days * 86_400_000);
}

function newPendingCookie(now: Date) {
  return token() + "." + addMinutes(now, codeExpiryMinutes).getTime();
}

function validPendingCookie(raw: string | null, now: Date): string | null {
  const match = raw?.match(/^[A-Za-z0-9_-]{32,}\.(\d+)$/);
  return match && Number(match[1]) > now.getTime() ? raw! : null;
}

function requirePendingCookie(raw: string | null, now: Date): string {
  const pendingCookie = validPendingCookie(raw, now);
  if (!pendingCookie) throw new UnauthorizedException({ error: "pending_expired" });
  return pendingCookie;
}

async function withinLimit(
  db: PoolClient,
  bucket: string,
  maximum: number,
  now: Date,
) {
  const cutoff = addMinutes(now, -rateWindowMinutes);
  const result = await db.query(
    `INSERT INTO login_rate_limits AS r(bucket, starts_at, requests) VALUES ($1, $3, 1)
     ON CONFLICT (bucket) DO UPDATE SET
       starts_at = CASE WHEN r.starts_at <= $4 THEN $3 ELSE r.starts_at END,
       requests = CASE WHEN r.starts_at <= $4 THEN 1 ELSE least(r.requests + 1, $2 + 1) END
     RETURNING requests`,
    [digest(bucket), maximum, now, cutoff],
  );
  return result.rows[0].requests <= maximum;
}

async function reserveAttempt(
  db: PoolClient,
  kind: "login_fail" | "code_fail",
  ip: string,
  email: string,
  now: Date,
) {
  if (
    !(await withinLimit(db, kind + ":source:" + ip, 30, now)) ||
    !(await withinLimit(db, kind + ":email:" + email, 5, now))
  ) {
    throw new HttpException("Too many requests", 429);
  }
}

async function releaseAttempt(
  db: PoolClient,
  kind: "login_fail" | "code_fail",
  ip: string,
  email: string,
) {
  await db.query(
    "UPDATE login_rate_limits SET requests = greatest(requests - 1, 0) WHERE bucket = $1",
    [digest(kind + ":source:" + ip)],
  );
  await clearLimit(db, kind + ":email:" + email);
}

async function clearLimit(db: PoolClient, bucket: string) {
  await db.query("DELETE FROM login_rate_limits WHERE bucket = $1", [
    digest(bucket),
  ]);
}

export class GoogleConsentRequired extends Error {}

const loginScryptChecks = 2;

function loginCandidateSlots(
  account: {
    password_hash: string | null;
    display_name: string | null;
    email_verified: boolean;
  } | null,
  newestPending: PendingCredentials | null,
): (PendingCredentials | null)[] {
  const fromAccount =
    account?.password_hash
      ? { passwordHash: account.password_hash, displayName: account.display_name }
      : null;
  const slots =
    !account || account.email_verified
      ? [fromAccount]
      : [newestPending, fromAccount];
  return [...slots, null, null].slice(0, loginScryptChecks);
}

interface PendingCredentials {
  passwordHash: string | null;
  displayName: string | null;
}

export interface AccountInfo {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  timezone: string;
  remindersEnabled: boolean;
  locale: Locale | null;
}

function formatAccount(row: {
  id: string;
  email: string;
  display_name: string | null;
  email_verified: boolean;
  timezone: string;
  reminders_enabled: boolean;
  locale?: string | null;
}): AccountInfo {
  return {
    id: row.id,
    email: row.email,
    name: row.display_name ?? row.email.split("@")[0],
    emailVerified: Boolean(row.email_verified),
    timezone: row.timezone,
    remindersEnabled: Boolean(row.reminders_enabled),
    locale: isLocale(row.locale) ? row.locale : null,
  };
}

@Injectable()
export class Identity implements OnApplicationShutdown {
  private readonly pendingDeliveries = new Set<Promise<unknown>>();

  constructor(@Inject(API_OPTIONS) private readonly options: ApiOptions) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.pendingDeliveries.size === 0) return;
    await Promise.allSettled([...this.pendingDeliveries]);
  }

  private scheduleDeliverCode(
    codeId: string,
    email: string,
    code: string,
    purpose: CodePurpose,
    locale?: Locale,
  ): void {
    const task = this.deliverCode(codeId, email, code, purpose, locale).finally(
      () => {
        this.pendingDeliveries.delete(task);
      },
    );
    this.pendingDeliveries.add(task);
  }

  now(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  private async issueCode(
    db: PoolClient,
    email: string,
    purpose: CodePurpose,
    now: Date,
    pending: PendingCredentials | null = null,
  ): Promise<{ id: string; code: string; pendingToken: string | null }> {
    const code = sixDigitCode();
    const pendingToken = pending ? newPendingCookie(now) : null;
    await db.query("DELETE FROM auth_codes WHERE expires_at <= $1", [now]);
    if (!pending) {
      await db.query(
        "DELETE FROM auth_codes WHERE lower(email) = $1 AND purpose = $2",
        [email, purpose],
      );
    }
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO auth_codes (email, purpose, code_hash, expires_at, pending_password_hash, pending_display_name, pending_token_digest)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        email,
        purpose,
        codeDigest(purpose, email, code),
        addMinutes(now, codeExpiryMinutes),
        pending?.passwordHash ?? null,
        pending?.displayName ?? null,
        pendingToken && digest(pendingToken),
      ],
    );
    return { id: inserted.rows[0].id, code, pendingToken };
  }

  private async deliverCode(
    codeId: string,
    email: string,
    code: string,
    purpose: CodePurpose,
    locale?: Locale,
  ): Promise<boolean> {
    try {
      await this.options.sendCode(email, code, purpose, locale);
      return true;
    } catch (error) {
      console.error(
        "auth code delivery failed:",
        error instanceof Error ? error.message : error,
      );
      await this.options.pool
        .query("DELETE FROM auth_codes WHERE id = $1", [codeId])
        .catch((cleanupError: unknown) =>
          console.error(
            "auth code cleanup failed:",
            cleanupError instanceof Error ? cleanupError.message : cleanupError,
          ),
        );
      return false;
    }
  }

  async createSession(db: PoolClient, accountId: string, now: Date): Promise<string> {
    const session = token();
    await db.query("DELETE FROM sessions WHERE expires_at <= $1", [now]);
    await db.query(
      "INSERT INTO sessions (digest, account_id, expires_at) VALUES ($1, $2, $3)",
      [digest(session), accountId, addDays(now, sessionDays)],
    );
    return session;
  }

  async signup(
    name: string,
    email: string,
    password: string,
    ip: string,
    locale?: Locale,
  ): Promise<string> {
    const now = this.now();
    const passwordHash = await hashPassword(password);
    const issued = await transaction(this.options.pool, async (db) => {
      await db.query("DELETE FROM login_rate_limits WHERE starts_at < $1", [
        addMinutes(now, -rateWindowMinutes),
      ]);
      if (!(await withinLimit(db, "signup:source:" + ip, 30, now))) {
        throw new HttpException("Too many requests", 429);
      }
      if (!(await withinLimit(db, "signup:email:" + email, 5, now))) {
        throw new HttpException("Too many requests", 429);
      }
      const existing = await db.query<{ email_verified: boolean; locale: string | null }>(
        "SELECT email_verified, locale FROM accounts WHERE lower(email) = $1",
        [email],
      );
      if (existing.rows[0]?.email_verified) {
        return null;
      }
      if (!existing.rowCount) {
        await db.query(
          `INSERT INTO accounts (email, display_name, password_hash, email_verified, consent_accepted_at, locale)
           VALUES ($1, $2, $3, false, $4, $5)`,
          [email, name, passwordHash, now, locale ?? null],
        );
      } else if (locale) {
        await db.query(
          "UPDATE accounts SET locale = $2 WHERE lower(email) = $1 AND NOT email_verified",
          [email, locale],
        );
      }
      const resolvedLocale = locale ?? (isLocale(existing.rows[0]?.locale) ? existing.rows[0].locale : undefined);
      const code = await this.issueCode(db, email, "verify_email", now, {
        passwordHash,
        displayName: name,
      });
      return { ...code, locale: resolvedLocale };
    });
    if (!issued) return newPendingCookie(now);
    this.scheduleDeliverCode(issued.id, email, issued.code, "verify_email", issued.locale);
    return issued.pendingToken!;
  }

  async resendVerification(
    email: string,
    rawPendingCookie: string | null,
    ip: string,
    requestedLocale?: Locale,
  ): Promise<string> {
    const now = this.now();
    const pendingCookie = requirePendingCookie(rawPendingCookie, now);
    const nextPendingCookie = newPendingCookie(now);
    const issued = await transaction(this.options.pool, async (db) => {
      if (!(await withinLimit(db, "code:source:" + ip, 30, now))) {
        throw new HttpException("Too many requests", 429);
      }
      if (!(await withinLimit(db, "code:email:" + email, 5, now))) {
        throw new HttpException("Too many requests", 429);
      }
      const code = sixDigitCode();
      const refreshed = await db.query<{ id: string; locale: string | null }>(
        `UPDATE auth_codes c SET code_hash = $3, expires_at = $4, pending_token_digest = $5
         FROM accounts a
         WHERE c.pending_token_digest = $2 AND lower(c.email) = $1 AND c.purpose = 'verify_email'
           AND lower(a.email) = $1 AND NOT a.email_verified
         RETURNING c.id, a.locale`,
        [
          email,
          digest(pendingCookie),
          codeDigest("verify_email", email, code),
          addMinutes(now, codeExpiryMinutes),
          digest(nextPendingCookie),
        ],
      );
      if (!refreshed.rowCount) return null;
      const stored = refreshed.rows[0].locale;
      const locale = requestedLocale ?? (isLocale(stored) ? stored : undefined);
      return { id: refreshed.rows[0].id, code, locale };
    });
    if (issued) {
      this.scheduleDeliverCode(issued.id, email, issued.code, "verify_email", issued.locale);
    }
    return nextPendingCookie;
  }

  async verifyEmail(
    email: string,
    code: string,
    rawPendingCookie: string | null,
    ip: string,
  ): Promise<string> {
    const now = this.now();
    const pendingCookie = requirePendingCookie(rawPendingCookie, now);
    const session = await transaction(this.options.pool, async (db) => {
      await reserveAttempt(db, "code_fail", ip, email, now);
      const consumed = await db.query<{
        pending_password_hash: string | null;
        pending_display_name: string | null;
      }>(
        `DELETE FROM auth_codes
         WHERE lower(email) = $1 AND purpose = 'verify_email' AND code_hash = $2 AND expires_at > $3
           AND pending_token_digest = $4
         RETURNING pending_password_hash, pending_display_name`,
        [email, codeDigest("verify_email", email, code), now, digest(pendingCookie)],
      );
      if (!consumed.rowCount) return null;
      await db.query(
        "DELETE FROM auth_codes WHERE lower(email) = $1 AND purpose = 'verify_email'",
        [email],
      );
      const pending = consumed.rows[0];
      const updated = await db.query<{ id: string }>(
        `UPDATE accounts
         SET password_hash = CASE WHEN email_verified THEN password_hash
                                  ELSE coalesce($3, password_hash) END,
             display_name = CASE WHEN email_verified THEN display_name
                                 ELSE coalesce($4, display_name) END,
             email_verified = true,
             email_verified_at = coalesce(email_verified_at, $2)
         WHERE lower(email) = $1
         RETURNING id`,
        [email, now, pending.pending_password_hash, pending.pending_display_name],
      );
      if (!updated.rowCount) return null;
      await releaseAttempt(db, "code_fail", ip, email);
      await clearLimit(db, "login_fail:email:" + email);
      return this.createSession(db, updated.rows[0].id, now);
    });
    if (!session) throw new UnauthorizedException();
    return session;
  }

  async login(
    email: string,
    password: string,
    rawPendingCookie: string | null,
    ip: string,
  ): Promise<{ session: string } | { pendingToken: string }> {
    const now = this.now();
    await transaction(this.options.pool, (db) =>
      reserveAttempt(db, "login_fail", ip, email, now),
    );

    const lookup = await this.options.pool.query<{
      id: string;
      password_hash: string | null;
      display_name: string | null;
      email_verified: boolean;
      locale: string | null;
    }>(
      "SELECT id, password_hash, display_name, email_verified, locale FROM accounts WHERE lower(email) = $1",
      [email],
    );
    const account = lookup.rows[0];
    const slots = loginCandidateSlots(
      account ?? null,
      account && !account.email_verified
        ? await this.newestPendingCredentials(email, rawPendingCookie, now)
        : null,
    );
    let matched: PendingCredentials | null = null;
    for (const slot of slots) {
      if (!slot?.passwordHash) {
        await dummyVerifyPassword(password);
      } else if ((await verifyPassword(password, slot.passwordHash)) && !matched) {
        matched = slot;
      }
    }

    if (!matched || !account) {
      throw new UnauthorizedException({ error: "invalid_credentials" });
    }

    if (!account.email_verified) {
      const pending = matched;
      const issued = await transaction(this.options.pool, async (db) => {
        await releaseAttempt(db, "login_fail", ip, email);
        if (!(await withinLimit(db, "code:source:" + ip, 30, now))) {
          throw new HttpException("Too many requests", 429);
        }
        if (!(await withinLimit(db, "code:email:" + email, 5, now))) {
          throw new HttpException("Too many requests", 429);
        }
        return this.issueCode(db, email, "verify_email", now, pending);
      });
      const accountLocale = isLocale(account.locale) ? account.locale : undefined;
      if (!(await this.deliverCode(issued.id, email, issued.code, "verify_email", accountLocale))) {
        throw new ServiceUnavailableException();
      }
      return { pendingToken: issued.pendingToken! };
    }

    return transaction(this.options.pool, async (db) => {
      await releaseAttempt(db, "login_fail", ip, email);
      return { session: await this.createSession(db, account.id, now) };
    });
  }

  private async newestPendingCredentials(
    email: string,
    rawPendingCookie: string | null,
    now: Date,
  ): Promise<PendingCredentials | null> {
    const pendingCookie = validPendingCookie(rawPendingCookie, now);
    const pending = await this.options.pool.query<{
      pending_password_hash: string;
      pending_display_name: string | null;
    }>(
      `SELECT pending_password_hash, pending_display_name
       FROM auth_codes
       WHERE lower(email) = $1 AND purpose = 'verify_email' AND expires_at > $2
         AND pending_password_hash IS NOT NULL
       ORDER BY coalesce(pending_token_digest = $3, false) DESC, created_at DESC
       LIMIT 1`,
      [email, now, pendingCookie && digest(pendingCookie)],
    );
    const row = pending.rows[0];
    return row
      ? { passwordHash: row.pending_password_hash, displayName: row.pending_display_name }
      : null;
  }

  async forgotPassword(email: string, ip: string, requestedLocale?: Locale) {
    const now = this.now();
    const issued = await transaction(this.options.pool, async (db) => {
      if (!(await withinLimit(db, "code:source:" + ip, 30, now))) {
        throw new HttpException("Too many requests", 429);
      }
      if (!(await withinLimit(db, "code:email:" + email, 5, now))) {
        throw new HttpException("Too many requests", 429);
      }
      const existing = await db.query<{ id: string; locale: string | null }>(
        "SELECT id, locale FROM accounts WHERE lower(email) = $1",
        [email],
      );
      if (!existing.rowCount) return null;
      const stored = existing.rows[0].locale;
      const locale = isLocale(stored) ? stored : requestedLocale;
      const code = await this.issueCode(db, email, "reset_password", now);
      return { ...code, locale };
    });
    if (issued) {
      this.scheduleDeliverCode(issued.id, email, issued.code, "reset_password", issued.locale);
    }
  }

  async verifyResetCode(email: string, code: string, ip: string) {
    const now = this.now();
    const valid = await transaction(this.options.pool, async (db) => {
      await reserveAttempt(db, "code_fail", ip, email, now);
      const found = await db.query(
        `SELECT 1 FROM auth_codes
         WHERE lower(email) = $1 AND purpose = 'reset_password' AND code_hash = $2 AND expires_at > $3`,
        [email, codeDigest("reset_password", email, code), now],
      );
      if (!found.rowCount) return false;
      await releaseAttempt(db, "code_fail", ip, email);
      return true;
    });
    if (!valid) throw new UnauthorizedException();
  }

  async resetPassword(
    email: string,
    code: string,
    newPassword: string,
    ip: string,
  ): Promise<string> {
    const now = this.now();
    const passwordHash = await hashPassword(newPassword);
    const session = await transaction(this.options.pool, async (db) => {
      await reserveAttempt(db, "code_fail", ip, email, now);
      const consumed = await db.query(
        `DELETE FROM auth_codes
         WHERE lower(email) = $1 AND purpose = 'reset_password' AND code_hash = $2 AND expires_at > $3
         RETURNING id`,
        [email, codeDigest("reset_password", email, code), now],
      );
      if (!consumed.rowCount) return null;
      await db.query("DELETE FROM auth_codes WHERE lower(email) = $1", [email]);
      const updated = await db.query<{ id: string }>(
        `UPDATE accounts
         SET password_hash = $2,
             email_verified = true,
             email_verified_at = coalesce(email_verified_at, $3)
         WHERE lower(email) = $1
         RETURNING id`,
        [email, passwordHash, now],
      );
      if (!updated.rowCount) return null;
      const accountId = updated.rows[0].id;
      await db.query("DELETE FROM sessions WHERE account_id = $1", [accountId]);
      await releaseAttempt(db, "code_fail", ip, email);
      await clearLimit(db, "login_fail:email:" + email);
      return this.createSession(db, accountId, now);
    });
    if (!session) throw new UnauthorizedException();
    return session;
  }

  async createOAuthState(consentAccepted: boolean): Promise<string> {
    const now = this.now();
    const state = token();
    await transaction(this.options.pool, async (db) => {
      await db.query("DELETE FROM oauth_states WHERE expires_at <= $1", [now]);
      await db.query(
        "INSERT INTO oauth_states (digest, expires_at, consent_accepted) VALUES ($1, $2, $3)",
        [digest(state), addMinutes(now, codeExpiryMinutes), consentAccepted],
      );
    });
    return state;
  }

  async consumeOAuthState(state: string): Promise<{ consentAccepted: boolean } | null> {
    const now = this.now();
    const res = await this.options.pool.query<{ consent_accepted: boolean }>(
      "DELETE FROM oauth_states WHERE digest = $1 AND expires_at > $2 RETURNING consent_accepted",
      [digest(state), now],
    );
    return res.rowCount ? { consentAccepted: res.rows[0].consent_accepted } : null;
  }

  async completeGoogleLogin(code: string, consentAccepted: boolean): Promise<string> {
    const google = this.options.google;
    if (!google?.clientId || !google?.clientSecret) {
      throw new ServiceUnavailableException("Google OAuth not configured");
    }
    const fetchImpl = google.fetchImpl ?? fetch;
    const redirectUri =
      new URL(this.options.origin).origin + "/api/v1/auth/google/callback";
    const tokenRes = await fetchImpl(
      google.tokenUrl ?? "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: google.clientId,
          client_secret: google.clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }).toString(),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!tokenRes.ok) {
      throw new UnauthorizedException("Google token exchange failed");
    }
    const tokenPayload = (await tokenRes.json()) as { access_token?: unknown };
    if (typeof tokenPayload.access_token !== "string" || !tokenPayload.access_token) {
      throw new UnauthorizedException("Missing Google access token");
    }

    const userRes = await fetchImpl(
      google.userinfoUrl ?? "https://openidconnect.googleapis.com/v1/userinfo",
      {
        method: "GET",
        headers: { Authorization: "Bearer " + tokenPayload.access_token },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!userRes.ok) {
      throw new UnauthorizedException("Google userinfo failed");
    }
    const profile = (await userRes.json()) as {
      sub?: unknown;
      email?: unknown;
      email_verified?: unknown;
      name?: unknown;
    };
    if (
      typeof profile.sub !== "string" ||
      !profile.sub.trim() ||
      profile.email_verified !== true
    ) {
      throw new UnauthorizedException("Unverified Google account");
    }
    const sub = profile.sub.trim();
    const email = normalizeEmail(profile.email);
    const rawName =
      typeof profile.name === "string"
        ? profile.name.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 120)
        : "";
    const displayName = rawName || email.split("@")[0];
    const now = this.now();

    return transaction(this.options.pool, async (db) => {
      const bySub = await db.query<{ id: string }>(
        "SELECT id FROM accounts WHERE google_sub = $1",
        [sub],
      );
      let accountId: string;
      if (bySub.rowCount) {
        accountId = bySub.rows[0].id;
        await db.query(
          `UPDATE accounts
           SET email_verified = true, email_verified_at = coalesce(email_verified_at, $2)
           WHERE id = $1`,
          [accountId, now],
        );
      } else {
        const byEmail = await db.query<{ id: string; email_verified: boolean }>(
          "SELECT id, email_verified FROM accounts WHERE lower(email) = $1",
          [email],
        );
        if (byEmail.rowCount) {
          accountId = byEmail.rows[0].id;
          const wasVerified = byEmail.rows[0].email_verified;
          if (!wasVerified && !consentAccepted) throw new GoogleConsentRequired();
          await db.query(
            `UPDATE accounts
             SET google_sub = $2,
                 email_verified = true,
                 email_verified_at = coalesce(email_verified_at, $3),
                 display_name = CASE WHEN $5::boolean THEN coalesce(display_name, $4) ELSE $4 END,
                 password_hash = CASE WHEN $5::boolean THEN password_hash ELSE NULL END,
                 consent_accepted_at = CASE WHEN $5::boolean THEN consent_accepted_at ELSE $3 END
             WHERE id = $1`,
            [accountId, sub, now, displayName, wasVerified],
          );
          if (!wasVerified) {
            await db.query("DELETE FROM sessions WHERE account_id = $1", [accountId]);
          }
        } else {
          if (!consentAccepted) throw new GoogleConsentRequired();
          const inserted = await db.query<{ id: string }>(
            `INSERT INTO accounts (email, display_name, email_verified, email_verified_at, google_sub, consent_accepted_at)
             VALUES ($1, $2, true, $3, $4, $3)
             RETURNING id`,
            [email, displayName, now, sub],
          );
          accountId = inserted.rows[0].id;
        }
      }
      await clearLimit(db, "login_fail:email:" + email);
      return this.createSession(db, accountId, now);
    });
  }

  async account(req: Request): Promise<AccountInfo> {
    const now = this.now();
    const result = await this.options.pool.query<{
      id: string;
      email: string;
      display_name: string | null;
      email_verified: boolean;
      timezone: string;
      reminders_enabled: boolean;
      locale: string | null;
    }>(
      `SELECT a.id, a.email, a.display_name, a.email_verified, a.timezone, a.reminders_enabled, a.locale
       FROM accounts a JOIN sessions s ON s.account_id = a.id
       WHERE s.digest = $1 AND s.expires_at > $2`,
      [sessionHash(req), now],
    );
    if (!result.rowCount) throw new UnauthorizedException();
    return formatAccount(result.rows[0]);
  }

  async deleteAccountData(accountId: string): Promise<number> {
    const now = this.now();
    const { deletedCount, storageKeys } = await transaction(this.options.pool, async (db) => {
      const docKeysRes = await db.query<{ storage_key: string }>(
        "SELECT storage_key FROM documents WHERE account_id = $1",
        [accountId],
      );
      await db.query(
        "DELETE FROM documents WHERE account_id = $1",
        [accountId],
      );
      await db.query(
        "DELETE FROM inbound_deliveries WHERE account_id = $1",
        [accountId],
      );
      const subs = await db.query(
        "DELETE FROM subscriptions WHERE account_id = $1",
        [accountId],
      );
      // Payment methods, vehicles and spaces go after their bills, which point at them.
      await db.query("DELETE FROM payment_methods WHERE account_id = $1", [accountId]);
      await db.query("DELETE FROM vehicles WHERE account_id = $1", [accountId]);
      await db.query("DELETE FROM bill_spaces WHERE account_id = $1", [accountId]);
      // Splits, friends' names and shares went with their bills; the PromptPay number is the account's.
      await db.query("DELETE FROM promptpay_profiles WHERE account_id = $1", [accountId]);
      // Feed answers, confirmed plans (also removed with their bills) and saved items. The shared
      // public stories and offers hold no account data and stay.
      await db.query("DELETE FROM feed_plan_matches WHERE account_id = $1", [accountId]);
      await db.query("DELETE FROM feed_item_states WHERE account_id = $1", [accountId]);
      await db.query("DELETE FROM feed_preferences WHERE account_id = $1", [accountId]);
      await db.query(
        "DELETE FROM legacy_import_batches WHERE account_id = $1",
        [accountId],
      );
      await db.query(
        "DELETE FROM reminder_jobs WHERE account_id = $1",
        [accountId],
      );
      const deletedCount = subs.rowCount ?? 0;
      await recordDeletionAudit(db, {
        scope: "account_data",
        accountId,
        itemsDeleted: deletedCount,
        now,
        logger: this.options.auditLogger,
      });
      return {
        deletedCount,
        storageKeys: docKeysRes.rows.map((r) => r.storage_key),
      };
    });
    const storage = this.options.receiptOcr?.storage;
    if (storage && storageKeys.length) {
      for (const key of storageKeys) {
        await storage.delete(key).catch(() => {});
      }
    }
    return deletedCount;
  }

  async deleteAccount(accountId: string): Promise<void> {
    const now = this.now();
    const storageKeys = await transaction(this.options.pool, async (db) => {
      const existing = await db.query<{ id: string; email: string }>(
        "SELECT id, email FROM accounts WHERE id = $1 FOR UPDATE",
        [accountId],
      );
      if (!existing.rowCount) return [] as string[];
      const email = existing.rows[0].email.toLowerCase();

      const docKeysRes = await db.query<{ storage_key: string }>(
        "SELECT storage_key FROM documents WHERE account_id = $1",
        [accountId],
      );

      const countRes = await db.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM subscriptions WHERE account_id = $1",
        [accountId],
      );
      const itemsDeleted = countRes.rows[0]?.count ?? 0;

      await db.query("DELETE FROM sessions WHERE account_id = $1", [accountId]);
      await db.query("DELETE FROM reminder_jobs WHERE account_id = $1", [accountId]);
      await db.query("DELETE FROM auth_codes WHERE lower(email) = $1", [email]);
      await db.query("DELETE FROM login_tokens WHERE lower(email) = $1", [email]);

      for (const prefix of [
        "signup:email:",
        "code:email:",
        "login_fail:email:",
        "code_fail:email:",
      ]) {
        await clearLimit(db, prefix + email);
      }

      await db.query("DELETE FROM accounts WHERE id = $1", [accountId]);

      await recordDeletionAudit(db, {
        scope: "account",
        accountId,
        itemsDeleted,
        now,
        logger: this.options.auditLogger,
      });

      return docKeysRes.rows.map((r) => r.storage_key);
    });
    const storage = this.options.receiptOcr?.storage;
    if (storage && storageKeys.length) {
      for (const key of storageKeys) {
        await storage.delete(key).catch(() => {});
      }
    }
  }
}

@Controller()
export class IdentityController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(API_OPTIONS) private readonly options: ApiOptions,
  ) {}

  private setPendingCookie(res: Response, pendingToken: string) {
    res.cookie(pendingCookieName, pendingToken, {
      ...cookieOptions,
      maxAge: codeExpiryMinutes * 60_000,
    });
  }

  private setSessionCookie(res: Response, session: string) {
    res.cookie(cookieName, session, {
      ...cookieOptions,
      maxAge: sessionDays * 86_400_000,
    });
  }

  @Post("auth/signup")
  @HttpCode(202)
  async signup(
    @Body() input: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { name, email, password, consent, locale } = fields(input, [
      "name",
      "email",
      "password",
      "consent",
      "locale",
    ]);
    const cleanName = normalizeName(name);
    const cleanEmail = normalizeEmail(email);
    const cleanPassword = validateNewPassword(password);
    if (consent !== true) throw new BadRequestException("Consent required");
    if (locale !== undefined && !isLocale(locale)) {
      throw new BadRequestException("Invalid locale");
    }
    const pendingToken = await this.identity.signup(
      cleanName,
      cleanEmail,
      cleanPassword,
      clientIp(req),
      isLocale(locale) ? locale : undefined,
    );
    this.setPendingCookie(res, pendingToken);
    return { accepted: true };
  }

  @Post("auth/verify-email")
  @HttpCode(204)
  async verifyEmail(
    @Body() input: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { email, code } = fields(input, ["email", "code"]);
    const cleanEmail = normalizeEmail(email);
    if (typeof code !== "string" || !/^\d{6}$/.test(code.trim())) {
      throw new UnauthorizedException();
    }
    const session = await this.identity.verifyEmail(
      cleanEmail,
      code.trim(),
      readCookie(req, pendingCookieName),
      clientIp(req),
    );
    this.setSessionCookie(res, session);
    res.clearCookie(pendingCookieName, cookieOptions);
  }

  @Post("auth/resend-verification")
  @HttpCode(202)
  async resendVerification(
    @Body() input: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { email, locale } = fields(input, ["email", "locale"]);
    const cleanEmail = normalizeEmail(email);
    if (locale !== undefined && !isLocale(locale)) {
      throw new BadRequestException("Invalid locale");
    }
    const pendingCookie = await this.identity.resendVerification(
      cleanEmail,
      readCookie(req, pendingCookieName),
      clientIp(req),
      isLocale(locale) ? locale : undefined,
    );
    this.setPendingCookie(res, pendingCookie);
    return { accepted: true };
  }

  @Post("auth/login")
  @HttpCode(204)
  async login(
    @Body() input: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { email, password } = fields(input, ["email", "password"]);
    const cleanEmail = normalizeEmail(email);
    if (typeof password !== "string" || !password || password.length > 256) {
      throw new UnauthorizedException({ error: "invalid_credentials" });
    }
    const result = await this.identity.login(
      cleanEmail,
      password,
      readCookie(req, pendingCookieName),
      clientIp(req),
    );
    if ("pendingToken" in result) {
      this.setPendingCookie(res, result.pendingToken);
      throw new ForbiddenException({ error: "verification_required" });
    }
    this.setSessionCookie(res, result.session);
  }

  @Post("auth/forgot-password")
  @HttpCode(202)
  async forgotPassword(@Body() input: unknown, @Req() req: Request) {
    const { email, locale } = fields(input, ["email", "locale"]);
    const cleanEmail = normalizeEmail(email);
    if (locale !== undefined && !isLocale(locale)) {
      throw new BadRequestException("Invalid locale");
    }
    await this.identity.forgotPassword(
      cleanEmail,
      clientIp(req),
      isLocale(locale) ? locale : undefined,
    );
    return { accepted: true };
  }

  @Post("auth/verify-reset-code")
  @HttpCode(204)
  async verifyResetCode(@Body() input: unknown, @Req() req: Request) {
    const { email, code } = fields(input, ["email", "code"]);
    const cleanEmail = normalizeEmail(email);
    if (typeof code !== "string" || !/^\d{6}$/.test(code.trim())) {
      throw new UnauthorizedException();
    }
    await this.identity.verifyResetCode(cleanEmail, code.trim(), clientIp(req));
  }

  @Post("auth/reset-password")
  @HttpCode(204)
  async resetPassword(
    @Body() input: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { email, code, password } = fields(input, ["email", "code", "password"]);
    const cleanEmail = normalizeEmail(email);
    const cleanPassword = validateNewPassword(password);
    if (typeof code !== "string" || !/^\d{6}$/.test(code.trim())) {
      throw new UnauthorizedException();
    }
    const session = await this.identity.resetPassword(
      cleanEmail,
      code.trim(),
      cleanPassword,
      clientIp(req),
    );
    this.setSessionCookie(res, session);
  }

  @Get("auth/google")
  async googleStart(
    @Query("consent") consent: string | undefined,
    @Res() res: Response,
  ) {
    const google = this.options.google;
    if (!google?.clientId || !google?.clientSecret) {
      res.redirect(302, "/login/?error=google_unavailable");
      return;
    }
    const state = await this.identity.createOAuthState(consent === "true");
    res.cookie(oauthCookieName, state, {
      ...cookieOptions,
      maxAge: codeExpiryMinutes * 60_000,
    });
    const redirectUri =
      new URL(this.options.origin).origin + "/api/v1/auth/google/callback";
    const authUrl = new URL(
      google.authUrl ?? "https://accounts.google.com/o/oauth2/v2/auth",
    );
    authUrl.searchParams.set("client_id", google.clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", "openid email profile");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("prompt", "select_account");
    res.redirect(302, authUrl.toString());
  }

  @Get("auth/google/callback")
  async googleCallback(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") oauthError: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const cookieState = readCookie(req, oauthCookieName);
    res.clearCookie(oauthCookieName, cookieOptions);
    const validState =
      typeof state === "string" &&
      !!state &&
      !!cookieState &&
      equalStrings(state, cookieState)
        ? await this.identity.consumeOAuthState(state)
        : null;
    if (!validState) {
      res.redirect(302, "/login/?error=google_failed");
      return;
    }
    if (oauthError) {
      res.redirect(302, "/login/?error=google_cancelled");
      return;
    }
    let consentRequired = false;
    const session =
      typeof code === "string" && code
        ? await this.identity
            .completeGoogleLogin(code, validState.consentAccepted)
            .catch((error: unknown) => {
              if (error instanceof GoogleConsentRequired) {
                consentRequired = true;
                return null;
              }
              console.error(
                "google sign-in failed:",
                error instanceof Error ? error.message : error,
              );
              return null;
            })
        : null;
    if (!session) {
      res.redirect(
        302,
        consentRequired
          ? "/signup/?error=consent_required"
          : "/login/?error=google_failed",
      );
      return;
    }
    this.setSessionCookie(res, session);
    res.redirect(302, "/app/");
  }

  @Post("auth/logout")
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.options.pool.query("DELETE FROM sessions WHERE digest = $1", [
      sessionHash(req),
    ]);
    res.clearCookie(cookieName, cookieOptions);
  }

  @Get("me")
  me(@Req() req: Request) {
    return this.identity.account(req);
  }

  @Patch("me")
  async updateMe(@Req() req: Request, @Body() input: unknown) {
    const account = await this.identity.account(req);
    const body = fields(input, ["timezone", "remindersEnabled", "locale"]);
    if (!Object.keys(body).length) throw new BadRequestException("Empty patch");

    let nextTimezone = account.timezone;
    if (body.timezone !== undefined) {
      if (
        typeof body.timezone !== "string" ||
        !body.timezone ||
        body.timezone.length > 100
      )
        throw new BadRequestException();
      try {
        new Intl.DateTimeFormat("en", { timeZone: body.timezone });
      } catch {
        throw new BadRequestException();
      }
      nextTimezone = body.timezone;
    }

    let nextRemindersEnabled = account.remindersEnabled;
    if (body.remindersEnabled !== undefined) {
      if (typeof body.remindersEnabled !== "boolean") {
        throw new BadRequestException();
      }
      nextRemindersEnabled = body.remindersEnabled;
    }

    let nextLocale: Locale | null = account.locale;
    if (body.locale !== undefined) {
      if (!isLocale(body.locale)) {
        throw new BadRequestException("Invalid locale");
      }
      nextLocale = body.locale;
    }

    const reminderSettingsChanged =
      nextTimezone !== account.timezone ||
      nextRemindersEnabled !== account.remindersEnabled;

    const now = this.identity.now();
    const updatedRow = await transaction(this.options.pool, async (db) => {
      const updated = await db.query<{
        id: string;
        email: string;
        display_name: string | null;
        email_verified: boolean;
        timezone: string;
        reminders_enabled: boolean;
        locale: string | null;
      }>(
        `UPDATE accounts
         SET timezone = $1, reminders_enabled = $2, locale = $3
         WHERE id = $4
         RETURNING id, email, display_name, email_verified, timezone, reminders_enabled, locale`,
        [nextTimezone, nextRemindersEnabled, nextLocale, account.id],
      );
      if (reminderSettingsChanged) {
        await syncAccountReminders(db, account.id, now);
      }
      return updated.rows[0];
    });
    return formatAccount(updatedRow);
  }

  @Delete("me/data")
  @HttpCode(204)
  async deleteMyData(@Req() req: Request) {
    const account = await this.identity.account(req);
    await this.identity.deleteAccountData(account.id);
  }

  @Delete("me")
  @HttpCode(204)
  async deleteMe(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const account = await this.identity.account(req);
    await this.identity.deleteAccount(account.id);
    res.clearCookie(cookieName, cookieOptions);
    res.clearCookie(pendingCookieName, cookieOptions);
    res.clearCookie(oauthCookieName, cookieOptions);
  }
}
