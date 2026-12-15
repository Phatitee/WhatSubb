import { createHash, randomBytes } from "node:crypto";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Injectable,
  Patch,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import { API_OPTIONS, type ApiOptions, fields, transaction } from "./shared";

const cookieName = "__Host-whatsubb";
const cookieOptions = {
  secure: true,
  httpOnly: true,
  sameSite: "lax",
  path: "/",
} as const;
const sessionDays = 30;
const token = () => randomBytes(32).toString("base64url");
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function sessionHash(req: Request) {
  const cookie = req.headers.cookie
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(cookieName + "="));
  if (!cookie) throw new UnauthorizedException();
  return digest(cookie.slice(cookieName.length + 1));
}

async function withinLimit(db: PoolClient, bucket: string, maximum: number) {
  const result = await db.query(
    `INSERT INTO login_rate_limits AS r(bucket, starts_at, requests) VALUES ($1, now(), 1)
     ON CONFLICT (bucket) DO UPDATE SET
       starts_at = CASE WHEN r.starts_at <= now() - interval '15 minutes' THEN now() ELSE r.starts_at END,
       requests = CASE WHEN r.starts_at <= now() - interval '15 minutes' THEN 1 ELSE least(r.requests+1,$2+1) END
     RETURNING requests`,
    [digest(bucket), maximum],
  );
  return result.rows[0].requests <= maximum;
}

@Injectable()
export class Identity {
  constructor(@Inject(API_OPTIONS) private readonly options: ApiOptions) {}
  async request(email: string, ip: string) {
    const code = token();
    const allowed = await transaction(this.options.pool, async (db) => {
      await db.query(
        "DELETE FROM login_rate_limits WHERE starts_at < now() - interval '15 minutes'",
      );
      const sourceAllowed = await withinLimit(db, "source:" + ip, 30);
      if (!sourceAllowed) return false;
      if (!(await withinLimit(db, "email:" + email, 5))) return false;
      await db.query("DELETE FROM login_tokens WHERE expires_at <= now()");
      await db.query("DELETE FROM sessions WHERE expires_at <= now()");
      await db.query(
        "INSERT INTO login_tokens VALUES ($1,$2,now()+interval '10 minutes')",
        [digest(code), email],
      );
      return true;
    });
    if (!allowed) throw new HttpException("Too many requests", 429);
    try {
      await this.options.sendCode(email, code);
    } catch (error) {
      console.error(
        "sign-in code delivery failed:",
        error instanceof Error ? error.message : error,
      );
      await this.options.pool.query(
        "DELETE FROM login_tokens WHERE digest=$1",
        [digest(code)],
      );
      throw new ServiceUnavailableException();
    }
  }
  async verify(code: string) {
    return transaction(this.options.pool, async (db) => {
      const consumed = await db.query(
        "DELETE FROM login_tokens WHERE digest=$1 AND expires_at>now() RETURNING email",
        [digest(code)],
      );
      if (!consumed.rowCount) throw new UnauthorizedException();
      const account = await db.query(
        `INSERT INTO accounts(email,email_verified_at) VALUES ($1,now())
         ON CONFLICT (lower(email)) DO UPDATE SET email_verified_at=coalesce(accounts.email_verified_at,now())
         RETURNING id`,
        [consumed.rows[0].email],
      );
      const session = token();
      await db.query(
        "INSERT INTO sessions VALUES ($1,$2,now()+make_interval(days => $3))",
        [digest(session), account.rows[0].id, sessionDays],
      );
      return session;
    });
  }
  async account(req: Request) {
    const result = await this.options.pool.query(
      `SELECT a.id,a.email,a.timezone FROM accounts a JOIN sessions s ON s.account_id=a.id
       WHERE s.digest=$1 AND s.expires_at>now()`,
      [sessionHash(req)],
    );
    if (!result.rowCount) throw new UnauthorizedException();
    return result.rows[0] as { id: string; email: string; timezone: string };
  }
}

@Controller()
export class IdentityController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(API_OPTIONS) private readonly options: ApiOptions,
  ) {}
  @Post("auth/request")
  @HttpCode(202)
  async request(@Body() input: unknown, @Req() req: Request) {
    const { email } = fields(input, ["email"]);
    if (
      typeof email !== "string" ||
      email.trim().length > 254 ||
      /[\x00-\x1f\x7f]/.test(email) ||
      !/^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/.test(email.trim())
    )
      throw new BadRequestException();
    await this.identity.request(
      email.trim().toLowerCase(),
      req.ip ?? req.socket.remoteAddress ?? "unknown",
    );
    return { accepted: true };
  }
  @Post("auth/verify")
  @HttpCode(200)
  async verify(
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { code } = fields(input, ["code"]);
    if (typeof code !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(code))
      throw new UnauthorizedException();
    res.cookie(cookieName, await this.identity.verify(code), {
      ...cookieOptions,
      maxAge: sessionDays * 86400000,
    });
    return { verified: true };
  }
  @Post("auth/logout")
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.options.pool.query("DELETE FROM sessions WHERE digest=$1", [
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
    const { timezone } = fields(input, ["timezone"]);
    if (typeof timezone !== "string" || !timezone || timezone.length > 100)
      throw new BadRequestException();
    try {
      new Intl.DateTimeFormat("en", { timeZone: timezone });
    } catch {
      throw new BadRequestException();
    }
    return (
      await this.options.pool.query(
        "UPDATE accounts SET timezone=$1 WHERE id=$2 RETURNING id,email,timezone",
        [timezone, account.id],
      )
    ).rows[0];
  }
}
