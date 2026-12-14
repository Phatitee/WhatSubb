import { BadRequestException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

export interface ApiOptions {
  pool: Pool;
  origin: string;
  trustedProxy?: string;
  sendCode: (email: string, code: string) => Promise<void>;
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
