import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Put,
  Req,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Request } from "express";
import type { Pool, PoolClient } from "pg";
import {
  PROMPTPAY_NAME_MAX,
  isPromptPayKind,
  maskPromptPayId,
  parsePromptPayId,
  type PromptPayKind,
  type PromptPayTarget,
} from "../../../../lib/promptpay";
import type { PromptPayView } from "../../../../lib/splits-api";
import { TokenCipher, isValidTokenKey } from "../cipher";
import { Identity } from "../identity";
import { API_OPTIONS, type ApiOptions, fields } from "../shared";

// The owner's PromptPay number. It is personal data: encrypted at rest, returned only as a mask
// or inside a QR for the owner, and never written to a log, email, notification or error.

/** Reads PROMPTPAY_ENCRYPTION_KEY. Without a valid one QR codes are off and everything else works. */
export function promptPayKeyFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = env.PROMPTPAY_ENCRYPTION_KEY?.trim();
  if (!key) return undefined;
  if (isValidTokenKey(key)) return key;
  console.warn("PROMPTPAY_ENCRYPTION_KEY must be 32 bytes, base64 encoded. PromptPay QR codes are off.");
  return undefined;
}

type ProfileRow = { kind: PromptPayKind; idCiphertext: string; last4: string; displayName: string };

function cleanDisplayName(value: unknown): string {
  const name = typeof value === "string" ? value.normalize("NFC").replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > PROMPTPAY_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name))
    throw new BadRequestException({ error: "display_name_invalid", message: "Enter the name to show beside the QR." });
  // The name is printed beside the QR and shown unmasked, so it must not carry an ID or phone number.
  if (name.replace(/\D/g, "").length >= 8)
    throw new BadRequestException({ error: "display_name_invalid", message: "Use a name, not a number." });
  return name;
}

@Injectable()
export class PromptPay {
  private readonly pool: Pool;
  private readonly cipher: TokenCipher | null;

  constructor(@Inject(API_OPTIONS) options: ApiOptions) {
    this.pool = options.pool;
    const key = options.promptPayEncryptionKey;
    this.cipher = key && isValidTokenKey(key) ? new TokenCipher(key) : null;
  }

  private async load(db: Pool | PoolClient, accountId: string): Promise<ProfileRow | undefined> {
    const { rows } = await db.query<ProfileRow>(
      `SELECT kind, id_ciphertext AS "idCiphertext", id_last4 AS last4, display_name AS "displayName"
       FROM promptpay_profiles WHERE account_id = $1`,
      [accountId],
    );
    return rows[0];
  }

  async view(accountId: string): Promise<PromptPayView> {
    const row = await this.load(this.pool, accountId);
    return {
      available: this.cipher !== null,
      profile: row ? { kind: row.kind, masked: maskPromptPayId(row.kind, row.last4), displayName: row.displayName } : null,
    };
  }

  /** Saves the number, or only the display name when `id` is left out. */
  async save(accountId: string, input: unknown): Promise<PromptPayView> {
    const cipher = this.requireCipher();
    const body = fields(input, ["kind", "id", "displayName"]);
    const displayName = cleanDisplayName(body.displayName);
    if (body.id === undefined) {
      const { rowCount } = await this.pool.query(
        "UPDATE promptpay_profiles SET display_name = $2, updated_at = now() WHERE account_id = $1",
        [accountId, displayName],
      );
      if (!rowCount) throw missing();
      return this.view(accountId);
    }
    if (!isPromptPayKind(body.kind) || typeof body.id !== "string" || body.id.length > 40) throw invalidNumber();
    const parsed = parsePromptPayId(body.kind, body.id);
    if (!parsed.ok) {
      if (parsed.reason === "national_id")
        throw new BadRequestException({
          error: "national_id_not_accepted",
          message: "WhatSubb does not accept or store a national ID number.",
        });
      throw invalidNumber();
    }
    await this.pool.query(
      `INSERT INTO promptpay_profiles (account_id, kind, id_ciphertext, id_last4, display_name)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (account_id) DO UPDATE
       SET kind = EXCLUDED.kind, id_ciphertext = EXCLUDED.id_ciphertext, id_last4 = EXCLUDED.id_last4,
           display_name = EXCLUDED.display_name, updated_at = now()`,
      [accountId, body.kind, cipher.seal(parsed.id, accountId), parsed.id.slice(-4), displayName],
    );
    return this.view(accountId);
  }

  async remove(accountId: string): Promise<void> {
    await this.pool.query("DELETE FROM promptpay_profiles WHERE account_id = $1", [accountId]);
  }

  /** The number to put in a QR. Fails with a reason the owner can act on. */
  async recipient(accountId: string): Promise<PromptPayTarget & { displayName: string }> {
    const cipher = this.requireCipher();
    const row = await this.load(this.pool, accountId);
    if (!row) throw missing();
    try {
      return { kind: row.kind, id: cipher.open(row.idCiphertext, accountId), displayName: row.displayName };
    } catch {
      // The server key changed since the number was saved.
      throw new ConflictException({ error: "promptpay_unreadable", message: "Enter your PromptPay number again." });
    }
  }

  private requireCipher(): TokenCipher {
    if (!this.cipher)
      throw new ServiceUnavailableException({ error: "promptpay_off", message: "PromptPay QR is not available." });
    return this.cipher;
  }
}

function missing() {
  return new ConflictException({ error: "promptpay_missing", message: "Add your PromptPay number first." });
}

function invalidNumber() {
  return new BadRequestException({
    error: "promptpay_invalid",
    message: "Enter a Thai mobile number or a 15-digit e-wallet ID.",
  });
}

@Controller("promptpay")
export class PromptPayController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(PromptPay) private readonly promptPay: PromptPay,
  ) {}

  @Get()
  async get(@Req() req: Request) {
    return this.promptPay.view((await this.identity.account(req)).id);
  }

  @Put()
  async put(@Req() req: Request, @Body() input: unknown) {
    return this.promptPay.save((await this.identity.account(req)).id, input);
  }

  @Delete()
  @HttpCode(204)
  async delete(@Req() req: Request) {
    await this.promptPay.remove((await this.identity.account(req)).id);
  }
}
