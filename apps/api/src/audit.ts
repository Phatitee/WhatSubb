import { createHash } from "node:crypto";
import type { PoolClient } from "pg";

export type DeletionScope = "subscription" | "document" | "account_data" | "account";

export interface DeletionAuditRecord {
  scope: DeletionScope;
  accountHash: string;
  resourceHash: string | null;
  itemsDeleted: number;
  at: string;
}

export type AuditLogger = (record: DeletionAuditRecord) => void;

export function hashIdentifier(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function defaultAuditLogger(record: DeletionAuditRecord): void {
  // Strictly PII-free structured audit record: no email, names, or amounts.
  console.info(
    JSON.stringify({
      event: "self_service_deletion",
      scope: record.scope,
      accountHash: record.accountHash,
      resourceHash: record.resourceHash,
      itemsDeleted: record.itemsDeleted,
      at: record.at,
    }),
  );
}

export async function recordDeletionAudit(
  db: PoolClient,
  params: {
    scope: DeletionScope;
    accountId: string;
    resourceId?: string | null;
    itemsDeleted: number;
    now: Date;
    logger?: AuditLogger;
  },
): Promise<DeletionAuditRecord> {
  const accountHash = hashIdentifier(params.accountId);
  const resourceHash = params.resourceId
    ? hashIdentifier(params.resourceId)
    : null;
  await db.query(
    `INSERT INTO deletion_audit_logs (scope, account_hash, resource_hash, items_deleted, created_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [params.scope, accountHash, resourceHash, params.itemsDeleted, params.now],
  );
  const record: DeletionAuditRecord = {
    scope: params.scope,
    accountHash,
    resourceHash,
    itemsDeleted: params.itemsDeleted,
    at: params.now.toISOString(),
  };
  (params.logger ?? defaultAuditLogger)(record);
  return record;
}
