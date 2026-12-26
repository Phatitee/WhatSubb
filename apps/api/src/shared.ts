import { BadRequestException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import { isLocale, type Locale } from "../../../lib/i18n";
import type { AuditLogger } from "./audit";
import type { LogoServiceOptions } from "./logos";
import type { SendEmail } from "./mail";
import type { DiscoveryOptions } from "./discovery/discovery-service";
import type { ReceiptOcrOptions } from "./receipts/receipt-service";

export type CodePurpose = "verify_email" | "reset_password";

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  authUrl?: string;
  tokenUrl?: string;
  userinfoUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface ApiOptions {
  pool: Pool;
  origin: string;
  trustedProxy?: string;
  sendCode: (email: string, code: string, purpose?: CodePurpose, locale?: Locale) => Promise<void>;
  sendEmail?: SendEmail;
  now?: () => Date;
  google?: GoogleOAuthConfig;
  auditLogger?: AuditLogger;
  logoOptions?: LogoServiceOptions;
  receiptOcr?: ReceiptOcrOptions;
  discovery?: DiscoveryOptions;
  /** Base64 32-byte key for PromptPay numbers. Without it QR codes are off and splits still work. */
  promptPayEncryptionKey?: string;
}
export const API_OPTIONS = Symbol("ApiOptions");

export async function transaction<T>(
  pool: Pool,
  action: (db: PoolClient) => Promise<T>,
) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await action(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

export function resolveRequestLocale(
  accountLocale?: Locale | null,
  req?: { headers?: Record<string, unknown> },
): Locale {
  const header = req?.headers?.["x-whatsubb-locale"];
  const rawHeader = Array.isArray(header) ? header[0] : header;
  if (isLocale(rawHeader)) return rawHeader;
  if (isLocale(accountLocale)) return accountLocale;
  return "en";
}

export function fields(
  input: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !allowed.includes(key))
  )
    throw new BadRequestException();
  return input as Record<string, unknown>;
}
