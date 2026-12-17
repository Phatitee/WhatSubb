import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import {
  DEFAULT_BILL_CATEGORY,
  customDatesTotalInMinorUnits,
  isBillCategory,
  isBillingCycle,
  isValidBillingDate,
  isValidCustomDueDate,
  isValidMinorAmount,
  maxCustomDueDates,
  maxCycleInterval,
  maxInstallmentsTotal,
  maxVariableRecentAmounts,
  type BillCategory,
  type BillingCycle,
  type CustomDueDate,
} from "../../../../lib/bills";
import { computeUserFixRate, type UserFixRateStats } from "../../../../lib/receipt-eval";
import {
  MAX_DOCUMENT_BYTES,
  MAX_PDF_PAGES,
  OCR_CONSENT_VERSION,
  computeEditedFields,
  findMatchingBills,
  sanitizeFilename,
  validateDocumentBytes,
  validateExtractionPayload,
  type DocumentType,
  type ExtractionFieldKey,
  type SuggestedBillMatch,
  type ValidatedFieldMeta,
} from "../../../../lib/receipt-ocr";
import { hashIdentifier, recordDeletionAudit } from "../audit";
import {
  DEFAULT_REMINDER_OFFSETS,
  replaceReminderOffsets,
  syncSubscriptionReminders,
} from "../reminders";
import { API_OPTIONS, type ApiOptions, transaction } from "../shared";
import {
  hydrateSubscriptionRow,
  loadOwnedSubscription,
  resolveBillingAnchorDay,
  subscriptionColumns,
  type SubscriptionRow,
} from "../tracker";
import {
  getInboundEmailAdapter,
  type NormalizedInboundEmail,
} from "./inbound-adapter";
import {
  DeterministicFakeOcrExtractor,
  type OcrExtractor,
} from "./ocr-adapter";
import {
  MemoryDocumentStorage,
  buildStorageKey,
  type DocumentStorage,
} from "./storage";

export interface ReceiptLogEvent {
  event: string;
  correlationId: string;
  accountHash?: string;
  deliveryId?: string;
  documentId?: string;
  candidateId?: string;
  status: string;
  errorCode?: string;
  attachmentCount?: number;
}

export type ReceiptLogger = (record: ReceiptLogEvent) => void;

export interface ReceiptOcrOptions {
  // null disables a missing production integration. undefined uses local defaults.
  storage?: DocumentStorage | null;
  ocrExtractor?: OcrExtractor | null;
  inboundWebhookSecret?: string;
  inboundDomain?: string | null;
  maxDocumentBytes?: number;
  maxPdfPages?: number;
  dailyOcrLimitPerAccount?: number;
  logger?: ReceiptLogger;
}

export interface ReceiptAddressView {
  address: string | null;
  active: boolean;
  verifiedSenderEmail: string;
  emailVerified: boolean;
  ocrConsentAccepted: boolean;
  ocrConsentVersion: string | null;
  createdAt: string | null;
  rotatedAt: string | null;
  disabledAt: string | null;
}

export interface DocumentSummary {
  id: string;
  subscriptionId: string | null;
  subscriptionName: string | null;
  inboundDeliveryId: string | null;
  source: "upload" | "email";
  originalFilename: string;
  mimeType: "image/jpeg" | "image/png" | "application/pdf";
  sizeBytes: number;
  sha256: string;
  ocrStatus: "none" | "queued" | "reading" | "ready" | "failed";
  ocrErrorCode: string | null;
  ocrErrorMessage: string | null;
  candidateId: string | null;
  candidateState: "awaiting_review" | "confirmed" | "skipped" | null;
  duplicateOfDocumentId?: string | null;
  createdAt: string;
}

export interface InboundDeliverySummary {
  id: string;
  provider: string;
  status: string;
  rejectionReason: string | null;
  attachmentCount: number;
  receivedAt: string;
}

export interface CandidateView {
  id: string;
  documentId: string;
  documentFilename: string;
  documentMimeType: string;
  documentSource: "upload" | "email";
  state: "awaiting_review" | "confirmed" | "skipped";
  documentType: DocumentType | null;
  extracted: {
    name: string | null;
    amountInMinorUnits: number | null;
    currency: "THB" | "USD" | null;
    cycle: BillingCycle | null;
    cycleInterval: number | null;
    dueDate: string | null;
    paidDate: string | null;
    trialEndDate: string | null;
    referenceNumber: string | null;
    documentType: DocumentType | null;
  };
  fieldsMeta: Partial<Record<ExtractionFieldKey, ValidatedFieldMeta>>;
  modelId: string | null;
  promptVersion: string | null;
  confirmedSubscriptionId: string | null;
  version: number;
  createdAt: string;
  suggestedMatches: SuggestedBillMatch[];
}

export interface CandidateDecisionInput {
  action: "create" | "update" | "skip";
  candidateVersion: number;
  targetSubscriptionId?: string;
  targetSubscriptionVersion?: number;
  fields?: {
    name?: unknown;
    amountInMinorUnits?: unknown;
    currency?: unknown;
    cycle?: unknown;
    category?: unknown;
    nextBillingDate?: unknown;
    trialEndDate?: unknown;
    cycleInterval?: unknown;
    installmentsTotal?: unknown;
    installmentsPaid?: unknown;
    variableRecentAmounts?: unknown;
    customDates?: unknown;
    recordPayment?: unknown;
    paidOn?: unknown;
  };
}

export interface InboundHandleResult {
  accepted: boolean;
  duplicate: boolean;
  status: string;
  deliveryId?: string;
  documentIds: string[];
  candidateIds: string[];
  rejectedAttachments: { filename: string; code: string; reason: string }[];
  duplicateAttachments: number;
}

const DEFAULT_INBOUND_DOMAIN = "receipts.whatsubb.local";
const DEFAULT_DAILY_OCR_LIMIT = 50;

function defaultReceiptLogger(record: ReceiptLogEvent): void {
  // Strictly PII-free structured log: never logs emails, filenames, amounts, or receipt text.
  console.info(JSON.stringify(record));
}

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function generateAddressToken(): string {
  // 20 bytes = 160 bits of entropy -> 40 lowercase hex chars
  return randomBytes(20).toString("hex");
}

function formatReceivingAddress(token: string, domain: string): string {
  return `rcpt-${token}@${domain}`;
}

function parseTokenFromRecipient(toEmail: string): string | null {
  const at = toEmail.indexOf("@");
  if (at <= 0) return null;
  const local = toEmail.slice(0, at).trim().toLowerCase();
  const stripped = local.startsWith("rcpt-") ? local.slice(5) : local;
  return /^[a-z0-9]{32,64}$/.test(stripped) ? stripped : null;
}

function decodeBase64Payload(raw: unknown): Buffer {
  if (typeof raw !== "string") {
    throw new BadRequestException({
      error: "invalid_file",
      message: "contentBase64 must be a base64 string.",
    });
  }
  const compact = raw.replace(/\s+/g, "");
  if (!compact) {
    return Buffer.alloc(0);
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
    throw new BadRequestException({
      error: "invalid_file",
      message: "File content is not valid base64.",
    });
  }
  return Buffer.from(compact, "base64");
}

function parseOptionalIsoDate(raw: unknown, label: string): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (
    typeof raw !== "string" ||
    raw.startsWith("0000") ||
    !isValidBillingDate(raw)
  ) {
    throw new BadRequestException(`Invalid ${label}`);
  }
  return raw;
}

function validateDecisionBillFields(
  input: NonNullable<CandidateDecisionInput["fields"]>,
) {
  const name = input.name;
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.trim().length > 120 ||
    name.includes("\0")
  ) {
    throw new BadRequestException("Invalid name");
  }
  const currency = input.currency;
  if (currency !== "THB" && currency !== "USD") {
    throw new BadRequestException("Invalid currency");
  }
  const cycle = input.cycle;
  if (!isBillingCycle(cycle)) {
    throw new BadRequestException("Invalid cycle");
  }
  const categoryRaw = input.category ?? DEFAULT_BILL_CATEGORY;
  if (!isBillCategory(categoryRaw)) {
    throw new BadRequestException("Invalid category");
  }
  const nextBillingDate = parseOptionalIsoDate(input.nextBillingDate, "nextBillingDate");
  const trialEndDate = parseOptionalIsoDate(input.trialEndDate, "trialEndDate");
  if (trialEndDate && nextBillingDate && trialEndDate > nextBillingDate) {
    throw new BadRequestException("Trial end date cannot be after next billing date");
  }
  const paidOn = parseOptionalIsoDate(input.paidOn, "paidOn");
  const recordPayment = Boolean(input.recordPayment && paidOn);

  let amountInMinorUnits: number;
  let cycleInterval: number | null = null;
  let installmentsTotal: number | null = null;
  let installmentsPaid: number | null = null;
  let variableRecentAmounts: number[] | null = null;
  let customDates: CustomDueDate[] | null = null;

  switch (cycle) {
    case "monthly":
    case "annual":
    case "weekly":
    case "one_time":
      if (!isValidMinorAmount(input.amountInMinorUnits)) {
        throw new BadRequestException("Invalid amount");
      }
      amountInMinorUnits = input.amountInMinorUnits;
      break;
    case "every_n_months":
    case "every_n_years":
      if (
        typeof input.cycleInterval !== "number" ||
        !Number.isSafeInteger(input.cycleInterval) ||
        input.cycleInterval < 2 ||
        input.cycleInterval > maxCycleInterval
      ) {
        throw new BadRequestException("Invalid cycleInterval");
      }
      if (!isValidMinorAmount(input.amountInMinorUnits)) {
        throw new BadRequestException("Invalid amount");
      }
      cycleInterval = input.cycleInterval;
      amountInMinorUnits = input.amountInMinorUnits;
      break;
    case "installments": {
      if (
        typeof input.installmentsTotal !== "number" ||
        !Number.isSafeInteger(input.installmentsTotal) ||
        input.installmentsTotal < 2 ||
        input.installmentsTotal > maxInstallmentsTotal
      ) {
        throw new BadRequestException("Invalid installmentsTotal");
      }
      const paid = input.installmentsPaid ?? 0;
      if (
        typeof paid !== "number" ||
        !Number.isSafeInteger(paid) ||
        paid < 0 ||
        paid > input.installmentsTotal
      ) {
        throw new BadRequestException("Invalid installmentsPaid");
      }
      if (!isValidMinorAmount(input.amountInMinorUnits)) {
        throw new BadRequestException("Invalid amount");
      }
      installmentsTotal = input.installmentsTotal;
      installmentsPaid = paid;
      amountInMinorUnits = input.amountInMinorUnits;
      break;
    }
    case "variable":
      if (
        input.variableRecentAmounts !== undefined &&
        input.variableRecentAmounts !== null
      ) {
        if (
          !Array.isArray(input.variableRecentAmounts) ||
          input.variableRecentAmounts.length > maxVariableRecentAmounts ||
          !input.variableRecentAmounts.every(isValidMinorAmount)
        ) {
          throw new BadRequestException("Invalid variableRecentAmounts");
        }
        variableRecentAmounts =
          input.variableRecentAmounts.length > 0 ? input.variableRecentAmounts : null;
      }
      if (!isValidMinorAmount(input.amountInMinorUnits)) {
        throw new BadRequestException("Invalid amount");
      }
      amountInMinorUnits = input.amountInMinorUnits;
      break;
    case "custom_dates": {
      if (
        !Array.isArray(input.customDates) ||
        input.customDates.length < 1 ||
        input.customDates.length > maxCustomDueDates ||
        !input.customDates.every((d) => isValidCustomDueDate(d as Partial<CustomDueDate>))
      ) {
        throw new BadRequestException("Invalid customDates");
      }
      customDates = input.customDates as CustomDueDate[];
      const total = customDatesTotalInMinorUnits(customDates);
      if (!isValidMinorAmount(total)) {
        throw new BadRequestException("Invalid amount");
      }
      amountInMinorUnits = total;
      break;
    }
  }

  return {
    name: name.trim(),
    amountInMinorUnits,
    currency: currency as "THB" | "USD",
    cycle,
    category: categoryRaw as BillCategory,
    nextBillingDate,
    trialEndDate,
    cycleInterval,
    installmentsTotal,
    installmentsPaid,
    variableRecentAmounts,
    customDates,
    recordPayment,
    paidOn,
  };
}

@Injectable()
export class ReceiptOcrService {
  private readonly documentStorage: DocumentStorage | null;
  private readonly extractor: OcrExtractor | null;
  private readonly inboundDomain: string | null;
  private readonly maxDocumentBytes: number;
  private readonly maxPdfPages: number;
  private readonly dailyOcrLimit: number;
  private readonly logger: ReceiptLogger;

  constructor(@Inject(API_OPTIONS) private readonly options: ApiOptions) {
    const cfg = options.receiptOcr ?? {};
    this.documentStorage = cfg.storage === undefined ? new MemoryDocumentStorage() : cfg.storage;
    this.extractor = cfg.ocrExtractor === undefined ? new DeterministicFakeOcrExtractor() : cfg.ocrExtractor;
    this.inboundDomain = cfg.inboundDomain === null
      ? null : (cfg.inboundDomain ?? DEFAULT_INBOUND_DOMAIN).trim().toLowerCase();
    this.maxDocumentBytes = cfg.maxDocumentBytes ?? MAX_DOCUMENT_BYTES;
    this.maxPdfPages = cfg.maxPdfPages ?? MAX_PDF_PAGES;
    this.dailyOcrLimit = cfg.dailyOcrLimitPerAccount ?? DEFAULT_DAILY_OCR_LIMIT;
    this.logger = cfg.logger ?? defaultReceiptLogger;
  }

  private get pool(): Pool {
    return this.options.pool;
  }

  private get storage(): DocumentStorage {
    if (!this.documentStorage) throw new ServiceUnavailableException({
      error: "receipt_storage_not_configured", message: "Receipt storage is not configured yet.",
    });
    return this.documentStorage;
  }

  private get ocrExtractor(): OcrExtractor {
    if (!this.extractor) throw new ServiceUnavailableException({
      error: "receipt_ocr_not_configured", message: "Receipt scanning is not configured yet.",
    });
    return this.extractor;
  }

  private get forwardingDomain(): string {
    if (!this.inboundDomain) throw new ServiceUnavailableException({
      error: "receipt_inbound_not_configured", message: "Receipt email forwarding is not configured yet.",
    });
    return this.inboundDomain;
  }

  private now(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  private get webhookSecret(): string | null {
    const secret = this.options.receiptOcr?.inboundWebhookSecret?.trim();
    return secret || null;
  }

  private log(record: ReceiptLogEvent): void {
    this.logger(record);
  }

  // ==========================================================================
  // C-29: Receipt Forwarding Address & OCR Consent
  // ==========================================================================

  private async loadAccountReceiptMeta(db: Pool | PoolClient, accountId: string) {
    const { rows } = await db.query<{
      email: string;
      email_verified: boolean;
      ocr_consent_accepted_at: Date | null;
      ocr_consent_version: string | null;
    }>(
      `SELECT email, email_verified, ocr_consent_accepted_at, ocr_consent_version
       FROM accounts WHERE id = $1`,
      [accountId],
    );
    if (!rows.length) throw new NotFoundException();
    return rows[0];
  }

  async getOrCreateReceiptAddress(accountId: string): Promise<ReceiptAddressView> {
    const domain = this.forwardingDomain;
    void this.storage;
    const now = this.now();
    return transaction(this.pool, async (db) => {
      const acct = await this.loadAccountReceiptMeta(db, accountId);
      const { rows } = await db.query<{
        id: string;
        token: string;
        active: boolean;
        created_at: Date;
        rotated_at: Date | null;
        disabled_at: Date | null;
      }>(
        `SELECT id, token, active, created_at, rotated_at, disabled_at
         FROM receipt_addresses
         WHERE account_id = $1
         ORDER BY active DESC, created_at DESC
         LIMIT 1`,
        [accountId],
      );

      let row = rows[0];
      if (!row) {
        const token = generateAddressToken();
        const inserted = await db.query<{
          id: string;
          token: string;
          active: boolean;
          created_at: Date;
          rotated_at: Date | null;
          disabled_at: Date | null;
        }>(
          `INSERT INTO receipt_addresses (account_id, token, active, created_at)
           VALUES ($1, $2, true, $3)
           RETURNING id, token, active, created_at, rotated_at, disabled_at`,
          [accountId, token, now],
        );
        row = inserted.rows[0];
      }

      return {
        address: row.active
          ? formatReceivingAddress(row.token, domain)
          : null,
        active: row.active,
        verifiedSenderEmail: acct.email,
        emailVerified: Boolean(acct.email_verified),
        ocrConsentAccepted: Boolean(acct.ocr_consent_accepted_at),
        ocrConsentVersion: acct.ocr_consent_version,
        createdAt: row.created_at.toISOString(),
        rotatedAt: row.rotated_at ? row.rotated_at.toISOString() : null,
        disabledAt: row.disabled_at ? row.disabled_at.toISOString() : null,
      };
    });
  }

  async rotateReceiptAddress(accountId: string): Promise<ReceiptAddressView> {
    const domain = this.forwardingDomain;
    void this.storage;
    const now = this.now();
    return transaction(this.pool, async (db) => {
      const acct = await this.loadAccountReceiptMeta(db, accountId);
      await db.query(
        `UPDATE receipt_addresses
         SET active = false, disabled_at = coalesce(disabled_at, $2)
         WHERE account_id = $1 AND active = true`,
        [accountId, now],
      );
      const token = generateAddressToken();
      const inserted = await db.query<{
        token: string;
        active: boolean;
        created_at: Date;
        rotated_at: Date | null;
        disabled_at: Date | null;
      }>(
        `INSERT INTO receipt_addresses (account_id, token, active, created_at, rotated_at)
         VALUES ($1, $2, true, $3, $3)
         RETURNING token, active, created_at, rotated_at, disabled_at`,
        [accountId, token, now],
      );
      const row = inserted.rows[0];
      return {
        address: formatReceivingAddress(row.token, domain),
        active: true,
        verifiedSenderEmail: acct.email,
        emailVerified: Boolean(acct.email_verified),
        ocrConsentAccepted: Boolean(acct.ocr_consent_accepted_at),
        ocrConsentVersion: acct.ocr_consent_version,
        createdAt: row.created_at.toISOString(),
        rotatedAt: row.rotated_at ? row.rotated_at.toISOString() : null,
        disabledAt: null,
      };
    });
  }

  async disableReceiptAddress(accountId: string): Promise<ReceiptAddressView> {
    const now = this.now();
    return transaction(this.pool, async (db) => {
      const acct = await this.loadAccountReceiptMeta(db, accountId);
      const updated = await db.query<{
        created_at: Date;
        rotated_at: Date | null;
        disabled_at: Date | null;
      }>(
        `UPDATE receipt_addresses
         SET active = false, disabled_at = $2
         WHERE account_id = $1 AND active = true
         RETURNING created_at, rotated_at, disabled_at`,
        [accountId, now],
      );
      const row = updated.rows[0];
      return {
        address: null,
        active: false,
        verifiedSenderEmail: acct.email,
        emailVerified: Boolean(acct.email_verified),
        ocrConsentAccepted: Boolean(acct.ocr_consent_accepted_at),
        ocrConsentVersion: acct.ocr_consent_version,
        createdAt: row?.created_at?.toISOString() ?? null,
        rotatedAt: row?.rotated_at?.toISOString() ?? null,
        disabledAt: row?.disabled_at?.toISOString() ?? now.toISOString(),
      };
    });
  }

  async getOcrConsent(accountId: string) {
    const acct = await this.loadAccountReceiptMeta(this.pool, accountId);
    return {
      ocrConsentAccepted: Boolean(acct.ocr_consent_accepted_at),
      ocrConsentVersion: acct.ocr_consent_version,
    };
  }

  async setOcrConsent(accountId: string, accepted: boolean) {
    if (accepted) {
      void this.ocrExtractor;
      void this.storage;
    }
    const now = this.now();
    await this.pool.query(
      `UPDATE accounts
       SET ocr_consent_accepted_at = $2, ocr_consent_version = $3
       WHERE id = $1`,
      [accountId, accepted ? now : null, accepted ? OCR_CONSENT_VERSION : null],
    );
    return this.inboundDomain && this.documentStorage
      ? this.getOrCreateReceiptAddress(accountId)
      : this.getOcrConsent(accountId);
  }

  // ==========================================================================
  // C-28: Document Attachments (Upload, List, Owner-Only View, Delete)
  // ==========================================================================

  async uploadDocument(
    accountId: string,
    input: {
      filename: unknown;
      contentBase64: unknown;
      subscriptionId?: unknown;
      runOcr?: unknown;
    },
  ): Promise<DocumentSummary> {
    const storage = this.storage;
    const runOcr = Boolean(input.runOcr);
    if (runOcr) void this.ocrExtractor;
    const bytes = decodeBase64Payload(input.contentBase64);
    const validation = validateDocumentBytes(bytes, {
      maxBytes: this.maxDocumentBytes,
      maxPdfPages: this.maxPdfPages,
    });
    if (!validation.ok) {
      throw new BadRequestException({
        error: validation.code,
        message: validation.reason,
      });
    }

    const filename = sanitizeFilename(input.filename);
    const subscriptionId =
      typeof input.subscriptionId === "string" && input.subscriptionId.trim()
        ? input.subscriptionId.trim()
        : null;

    if (subscriptionId) {
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          subscriptionId,
        )
      ) {
        throw new BadRequestException("Invalid subscriptionId");
      }
      await loadOwnedSubscription(this.pool, accountId, subscriptionId);
    }

    if (runOcr) {
      const acct = await this.loadAccountReceiptMeta(this.pool, accountId);
      if (!acct.ocr_consent_accepted_at) {
        throw new ForbiddenException({
          error: "ocr_consent_required",
          message: "Please accept AI OCR consent before scanning documents.",
        });
      }
    }

    const sha256 = sha256Hex(bytes);
    const docId = randomUUID();
    const storageKey = buildStorageKey(accountId, docId);
    const now = this.now();

    // Check for prior identical file in this account (warning metadata only on manual upload)
    const dupRes = await this.pool.query<{ id: string }>(
      `SELECT id FROM documents
       WHERE account_id = $1 AND sha256 = $2
       ORDER BY created_at DESC LIMIT 1`,
      [accountId, sha256],
    );
    const duplicateOfDocumentId = dupRes.rows[0]?.id ?? null;

    await storage.put(storageKey, bytes, validation.mimeType);

    try {
      await transaction(this.pool, async (db) => {
        await db.query(
          `INSERT INTO documents (
            id, account_id, subscription_id, source, original_filename,
            mime_type, size_bytes, sha256, storage_key, ocr_status, created_at
          ) VALUES ($1,$2,$3,'upload',$4,$5,$6,$7,$8,$9,$10)`,
          [
            docId,
            accountId,
            subscriptionId,
            filename,
            validation.mimeType,
            validation.sizeBytes,
            sha256,
            storageKey,
            runOcr ? "queued" : "none",
            now,
          ],
        );
        if (runOcr) {
          await db.query(
            `INSERT INTO extraction_jobs (account_id, document_id, state, created_at)
             VALUES ($1, $2, 'queued', $3)`,
            [accountId, docId, now],
          );
        }
      });
    } catch (error) {
      await storage.delete(storageKey).catch(() => {});
      throw error;
    }

    if (runOcr) {
      await this.runExtractionForDocument(accountId, docId);
    }

    const doc = await this.getDocument(accountId, docId);
    return { ...doc, duplicateOfDocumentId };
  }

  async listDocuments(
    accountId: string,
    filters: { subscriptionId?: string; source?: string } = {},
  ): Promise<DocumentSummary[]> {
    const params: unknown[] = [accountId];
    const where: string[] = ["d.account_id = $1"];

    if (filters.subscriptionId) {
      params.push(filters.subscriptionId);
      where.push(`d.subscription_id = $${params.length}`);
    }
    if (filters.source) {
      if (filters.source !== "upload" && filters.source !== "email") {
        throw new BadRequestException("Invalid source filter");
      }
      params.push(filters.source);
      where.push(`d.source = $${params.length}`);
    }

    const { rows } = await this.pool.query<{
      id: string;
      subscription_id: string | null;
      subscription_name: string | null;
      inbound_delivery_id: string | null;
      source: "upload" | "email";
      original_filename: string;
      mime_type: "image/jpeg" | "image/png" | "application/pdf";
      size_bytes: number;
      sha256: string;
      ocr_status: "none" | "queued" | "reading" | "ready" | "failed";
      ocr_error_code: string | null;
      ocr_error_message: string | null;
      candidate_id: string | null;
      candidate_state: "awaiting_review" | "confirmed" | "skipped" | null;
      created_at: Date;
    }>(
      `SELECT d.id,
              d.subscription_id,
              s.name AS subscription_name,
              d.inbound_delivery_id,
              d.source,
              d.original_filename,
              d.mime_type,
              d.size_bytes,
              d.sha256,
              d.ocr_status,
              d.ocr_error_code,
              d.ocr_error_message,
              c.id AS candidate_id,
              c.state AS candidate_state,
              d.created_at
       FROM documents d
       LEFT JOIN subscriptions s
         ON s.account_id = d.account_id AND s.id = d.subscription_id
       LEFT JOIN LATERAL (
         SELECT id, state
         FROM receipt_candidates rc
         WHERE rc.account_id = d.account_id AND rc.document_id = d.id
         ORDER BY rc.created_at DESC
         LIMIT 1
       ) c ON true
       WHERE ${where.join(" AND ")}
       ORDER BY d.created_at DESC, d.id DESC`,
      params,
    );

    return rows.map((row) => ({
      id: row.id,
      subscriptionId: row.subscription_id,
      subscriptionName: row.subscription_name,
      inboundDeliveryId: row.inbound_delivery_id,
      source: row.source,
      originalFilename: row.original_filename,
      mimeType: row.mime_type,
      sizeBytes: row.size_bytes,
      sha256: row.sha256,
      ocrStatus: row.ocr_status,
      ocrErrorCode: row.ocr_error_code,
      ocrErrorMessage: row.ocr_error_message,
      candidateId: row.candidate_id,
      candidateState: row.candidate_state,
      createdAt: row.created_at.toISOString(),
    }));
  }

  async getDocument(accountId: string, documentId: string): Promise<DocumentSummary> {
    const docs = await this.pool.query<{
      id: string;
      subscription_id: string | null;
      subscription_name: string | null;
      inbound_delivery_id: string | null;
      source: "upload" | "email";
      original_filename: string;
      mime_type: "image/jpeg" | "image/png" | "application/pdf";
      size_bytes: number;
      sha256: string;
      ocr_status: "none" | "queued" | "reading" | "ready" | "failed";
      ocr_error_code: string | null;
      ocr_error_message: string | null;
      candidate_id: string | null;
      candidate_state: "awaiting_review" | "confirmed" | "skipped" | null;
      created_at: Date;
    }>(
      `SELECT d.id,
              d.subscription_id,
              s.name AS subscription_name,
              d.inbound_delivery_id,
              d.source,
              d.original_filename,
              d.mime_type,
              d.size_bytes,
              d.sha256,
              d.ocr_status,
              d.ocr_error_code,
              d.ocr_error_message,
              c.id AS candidate_id,
              c.state AS candidate_state,
              d.created_at
       FROM documents d
       LEFT JOIN subscriptions s
         ON s.account_id = d.account_id AND s.id = d.subscription_id
       LEFT JOIN LATERAL (
         SELECT id, state
         FROM receipt_candidates rc
         WHERE rc.account_id = d.account_id AND rc.document_id = d.id
         ORDER BY rc.created_at DESC
         LIMIT 1
       ) c ON true
       WHERE d.account_id = $1 AND d.id = $2`,
      [accountId, documentId],
    );
    if (!docs.rowCount) throw new NotFoundException();
    const row = docs.rows[0];
    return {
      id: row.id,
      subscriptionId: row.subscription_id,
      subscriptionName: row.subscription_name,
      inboundDeliveryId: row.inbound_delivery_id,
      source: row.source,
      originalFilename: row.original_filename,
      mimeType: row.mime_type,
      sizeBytes: row.size_bytes,
      sha256: row.sha256,
      ocrStatus: row.ocr_status,
      ocrErrorCode: row.ocr_error_code,
      ocrErrorMessage: row.ocr_error_message,
      candidateId: row.candidate_id,
      candidateState: row.candidate_state,
      createdAt: row.created_at.toISOString(),
    };
  }

  async getDocumentContent(
    accountId: string,
    documentId: string,
  ): Promise<{ bytes: Buffer; mimeType: string; filename: string }> {
    const { rows } = await this.pool.query<{
      storage_key: string;
      mime_type: string;
      original_filename: string;
    }>(
      `SELECT storage_key, mime_type, original_filename
       FROM documents
       WHERE account_id = $1 AND id = $2`,
      [accountId, documentId],
    );
    if (!rows.length) throw new NotFoundException();
    const bytes = await this.storage.get(rows[0].storage_key);
    if (!bytes) throw new NotFoundException("Stored document missing");
    return {
      bytes,
      mimeType: rows[0].mime_type,
      filename: rows[0].original_filename,
    };
  }

  async deleteDocument(accountId: string, documentId: string): Promise<void> {
    const storage = this.storage;
    const now = this.now();
    const storageKey = await transaction(this.pool, async (db) => {
      const existing = await db.query<{ storage_key: string }>(
        `SELECT storage_key FROM documents
         WHERE account_id = $1 AND id = $2
         FOR UPDATE`,
        [accountId, documentId],
      );
      if (!existing.rowCount) throw new NotFoundException();

      await db.query(
        "DELETE FROM documents WHERE account_id = $1 AND id = $2",
        [accountId, documentId],
      );

      await recordDeletionAudit(db, {
        scope: "document",
        accountId,
        resourceId: documentId,
        itemsDeleted: 1,
        now,
        logger: this.options.auditLogger,
      });

      return existing.rows[0].storage_key;
    });

    await storage.delete(storageKey);
  }

  async deleteStorageKeys(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      await this.storage.delete(key).catch(() => {});
    }
  }

  // ==========================================================================
  // C-29: Inbound Email Webhook Ingestion
  // ==========================================================================

  async handleInboundWebhook(
    rawBody: Buffer,
    parsedBody: unknown,
    headers: Record<string, string | string[] | undefined>,
    provider = "cloudflare",
  ): Promise<InboundHandleResult> {
    const correlationId = randomUUID();
    const secret = this.webhookSecret;
    void this.forwardingDomain;
    if (!secret) {
      throw new ServiceUnavailableException({
        error: "receipt_inbound_not_configured", message: "Receipt email forwarding is not configured yet.",
      });
    }

    const adapter = getInboundEmailAdapter(provider);
    if (!adapter) {
      throw new BadRequestException("Unsupported inbound email provider");
    }

    const now = this.now();
    const sigCheck = adapter.verifySignature(rawBody, headers, secret, now);
    if (!sigCheck.ok) {
      this.log({
        event: "inbound_webhook_rejected",
        correlationId,
        status: "invalid_signature",
        errorCode: "invalid_signature",
      });
      throw new UnauthorizedException({
        error: "invalid_signature",
        message: sigCheck.reason,
      });
    }
    const storage = this.storage;

    let email: NormalizedInboundEmail;
    try {
      email = adapter.parsePayload(parsedBody, now);
    } catch (error) {
      throw new BadRequestException({
        error: "invalid_payload",
        message: error instanceof Error ? error.message : "Invalid inbound payload",
      });
    }

    // 1. Idempotency check on (provider, provider_event_id)
    const existingEvent = await this.pool.query<{
      id: string;
      account_id: string;
      status: string;
    }>(
      `SELECT id, account_id, status
       FROM inbound_deliveries
       WHERE provider = $1 AND provider_event_id = $2`,
      [email.provider, email.providerEventId],
    );
    if (existingEvent.rowCount) {
      const deliveryId = existingEvent.rows[0].id;
      const docs = await this.pool.query<{ id: string }>(
        "SELECT id FROM documents WHERE inbound_delivery_id = $1",
        [deliveryId],
      );
      const cands = await this.pool.query<{ id: string }>(
        `SELECT rc.id FROM receipt_candidates rc
         JOIN documents d ON d.account_id = rc.account_id AND d.id = rc.document_id
         WHERE d.inbound_delivery_id = $1`,
        [deliveryId],
      );
      this.log({
        event: "inbound_email_duplicate",
        correlationId,
        accountHash: hashIdentifier(existingEvent.rows[0].account_id),
        deliveryId,
        status: "duplicate",
      });
      return {
        accepted: true,
        duplicate: true,
        status: "duplicate",
        deliveryId,
        documentIds: docs.rows.map((r) => r.id),
        candidateIds: cands.rows.map((r) => r.id),
        rejectedAttachments: [],
        duplicateAttachments: 0,
      };
    }

    // 2. Lookup receiving address token
    const token = parseTokenFromRecipient(email.to);
    if (!token) {
      this.log({
        event: "inbound_email_unknown_recipient",
        correlationId,
        status: "rejected_unknown",
      });
      return {
        accepted: false,
        duplicate: false,
        status: "rejected_unknown",
        documentIds: [],
        candidateIds: [],
        rejectedAttachments: [],
        duplicateAttachments: 0,
      };
    }

    const addrRes = await this.pool.query<{
      id: string;
      account_id: string;
      active: boolean;
      email: string;
      email_verified: boolean;
      ocr_consent_accepted_at: Date | null;
    }>(
      `SELECT ra.id, ra.account_id, ra.active, a.email, a.email_verified, a.ocr_consent_accepted_at
       FROM receipt_addresses ra
       JOIN accounts a ON a.id = ra.account_id
       WHERE ra.token = $1`,
      [token],
    );
    if (!addrRes.rowCount) {
      this.log({
        event: "inbound_email_unknown_recipient",
        correlationId,
        status: "rejected_unknown",
      });
      return {
        accepted: false,
        duplicate: false,
        status: "rejected_unknown",
        documentIds: [],
        candidateIds: [],
        rejectedAttachments: [],
        duplicateAttachments: 0,
      };
    }

    const target = addrRes.rows[0];
    const accountId = target.account_id;
    const senderHash = sha256Hex(email.from.toLowerCase());
    const rawExpiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    // 3. Check active receiving address (rotated or disabled addresses are rejected)
    if (!target.active) {
      const deliveryId = await this.insertDelivery({
        accountId,
        receiptAddressId: target.id,
        email,
        senderHash,
        senderVerified: false,
        status: "rejected_disabled",
        rejectionReason: "Receiving address is disabled or rotated",
        attachmentCount: email.attachments.length,
        now,
        rawExpiresAt,
      });
      this.log({
        event: "inbound_email_rejected",
        correlationId,
        accountHash: hashIdentifier(accountId),
        deliveryId,
        status: "rejected_disabled",
      });
      return {
        accepted: false,
        duplicate: false,
        status: "rejected_disabled",
        deliveryId,
        documentIds: [],
        candidateIds: [],
        rejectedAttachments: [],
        duplicateAttachments: 0,
      };
    }

    // 4. Verified sender check (must match account's verified email)
    const senderMatchesAccount =
      Boolean(target.email_verified) &&
      email.from.toLowerCase() === target.email.toLowerCase();
    if (!senderMatchesAccount) {
      const deliveryId = await this.insertDelivery({
        accountId,
        receiptAddressId: target.id,
        email,
        senderHash,
        senderVerified: false,
        status: "rejected_sender",
        rejectionReason: "Sender email does not match the account's verified email",
        attachmentCount: email.attachments.length,
        now,
        rawExpiresAt,
      });
      this.log({
        event: "inbound_email_rejected",
        correlationId,
        accountHash: hashIdentifier(accountId),
        deliveryId,
        status: "rejected_sender",
      });
      return {
        accepted: false,
        duplicate: false,
        status: "rejected_sender",
        deliveryId,
        documentIds: [],
        candidateIds: [],
        rejectedAttachments: [],
        duplicateAttachments: 0,
      };
    }

    // 5. SPF/DKIM/DMARC sender authenticity check (From header alone is never enough)
    const mailAuthPassed =
      email.auth.dkimPass || (email.auth.spfPass && email.auth.dmarcPass);
    if (!mailAuthPassed) {
      const deliveryId = await this.insertDelivery({
        accountId,
        receiptAddressId: target.id,
        email,
        senderHash,
        senderVerified: true,
        status: "rejected_auth",
        rejectionReason: "Email failed SPF/DKIM/DMARC authentication checks",
        attachmentCount: email.attachments.length,
        now,
        rawExpiresAt,
      });
      this.log({
        event: "inbound_email_rejected",
        correlationId,
        accountHash: hashIdentifier(accountId),
        deliveryId,
        status: "rejected_auth",
      });
      return {
        accepted: false,
        duplicate: false,
        status: "rejected_auth",
        deliveryId,
        documentIds: [],
        candidateIds: [],
        rejectedAttachments: [],
        duplicateAttachments: 0,
      };
    }

    // 6. Idempotency check on message_id per account
    if (email.messageId) {
      const existingMsg = await this.pool.query<{ id: string }>(
        `SELECT id FROM inbound_deliveries
         WHERE account_id = $1 AND message_id = $2
           AND status IN ('accepted', 'processed')
         LIMIT 1`,
        [accountId, email.messageId],
      );
      if (existingMsg.rowCount) {
        const deliveryId = await this.insertDelivery({
          accountId,
          receiptAddressId: target.id,
          email,
          senderHash,
          senderVerified: true,
          status: "duplicate",
          rejectionReason: "Duplicate email Message-ID",
          attachmentCount: email.attachments.length,
          now,
          rawExpiresAt,
        });
        this.log({
          event: "inbound_email_duplicate",
          correlationId,
          accountHash: hashIdentifier(accountId),
          deliveryId,
          status: "duplicate",
        });
        return {
          accepted: true,
          duplicate: true,
          status: "duplicate",
          deliveryId,
          documentIds: [],
          candidateIds: [],
          rejectedAttachments: [],
          duplicateAttachments: 0,
        };
      }
    }

    // 7. Record accepted delivery, validate & store attachments, dedupe on attachment sha256
    const hasOcrConsent = Boolean(target.ocr_consent_accepted_at);
    if (hasOcrConsent) void this.ocrExtractor;
    const deliveryId = await this.insertDelivery({
      accountId,
      receiptAddressId: target.id,
      email,
      senderHash,
      senderVerified: true,
      status: "accepted",
      rejectionReason: null,
      attachmentCount: email.attachments.length,
      now,
      rawExpiresAt,
    });

    const documentIds: string[] = [];
    const candidateIds: string[] = [];
    const rejectedAttachments: { filename: string; code: string; reason: string }[] = [];
    let duplicateAttachments = 0;

    for (const att of email.attachments) {
      const safeName = sanitizeFilename(att.filename);
      const check = validateDocumentBytes(att.content, {
        maxBytes: this.maxDocumentBytes,
        maxPdfPages: this.maxPdfPages,
      });
      if (!check.ok) {
        rejectedAttachments.push({
          filename: safeName,
          code: check.code,
          reason: check.reason,
        });
        continue;
      }

      const sha256 = sha256Hex(att.content);
      // Idempotency on attachment hash for email deliveries in the same account
      const dupAtt = await this.pool.query<{ id: string }>(
        `SELECT id FROM documents
         WHERE account_id = $1 AND sha256 = $2 AND source = 'email'
         LIMIT 1`,
        [accountId, sha256],
      );
      if (dupAtt.rowCount) {
        duplicateAttachments += 1;
        continue;
      }

      const docId = randomUUID();
      const storageKey = buildStorageKey(accountId, docId);
      await storage.put(storageKey, att.content, check.mimeType);

      try {
        await transaction(this.pool, async (db) => {
          await db.query(
            `INSERT INTO documents (
              id, account_id, inbound_delivery_id, source, original_filename,
              mime_type, size_bytes, sha256, storage_key, ocr_status, created_at
            ) VALUES ($1,$2,$3,'email',$4,$5,$6,$7,$8,$9,$10)`,
            [
              docId,
              accountId,
              deliveryId,
              safeName,
              check.mimeType,
              check.sizeBytes,
              sha256,
              storageKey,
              hasOcrConsent ? "queued" : "none",
              now,
            ],
          );
          if (hasOcrConsent) {
            await db.query(
              `INSERT INTO extraction_jobs (account_id, document_id, state, created_at)
               VALUES ($1, $2, 'queued', $3)`,
              [accountId, docId, now],
            );
          }
        });
        documentIds.push(docId);
      } catch (error) {
        await storage.delete(storageKey).catch(() => {});
        throw error;
      }
    }

    // Run OCR on newly stored email attachments (only if account gave OCR consent)
    if (hasOcrConsent) {
      for (const docId of documentIds) {
        const candidateId = await this.runExtractionForDocument(
          accountId,
          docId,
          email.textBody,
        );
        if (candidateId) candidateIds.push(candidateId);
      }
    }

    // Mark delivery processed (or failed if no valid attachments and no duplicates) and mark raw email deleted immediately
    const finalStatus =
      documentIds.length > 0 || duplicateAttachments > 0 ? "processed" : "failed";
    const finalReason =
      finalStatus === "failed"
        ? rejectedAttachments.length
          ? rejectedAttachments.map((r) => `${r.code}: ${r.reason}`).join("; ")
          : "No supported JPEG, PNG, or PDF attachments found in email"
        : null;

    await this.pool.query(
      `UPDATE inbound_deliveries
       SET status = $2, rejection_reason = $3, raw_deleted_at = $4
       WHERE id = $1`,
      [deliveryId, finalStatus, finalReason, this.now()],
    );

    this.log({
      event: "inbound_email_processed",
      correlationId,
      accountHash: hashIdentifier(accountId),
      deliveryId,
      status: finalStatus,
      attachmentCount: documentIds.length,
    });

    return {
      accepted: true,
      duplicate: duplicateAttachments > 0 && documentIds.length === 0,
      status: finalStatus,
      deliveryId,
      documentIds,
      candidateIds,
      rejectedAttachments,
      duplicateAttachments,
    };
  }

  private async insertDelivery(params: {
    accountId: string;
    receiptAddressId: string;
    email: NormalizedInboundEmail;
    senderHash: string;
    senderVerified: boolean;
    status: string;
    rejectionReason: string | null;
    attachmentCount: number;
    now: Date;
    rawExpiresAt: Date;
  }): Promise<string> {
    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO inbound_deliveries (
        account_id, receipt_address_id, provider, provider_event_id, message_id,
        sender_hash, sender_verified, auth_spf_pass, auth_dkim_pass, auth_dmarc_pass,
        status, rejection_reason, attachment_count, received_at, raw_expires_at, raw_deleted_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      RETURNING id`,
      [
        params.accountId,
        params.receiptAddressId,
        params.email.provider,
        params.email.providerEventId,
        params.email.messageId,
        params.senderHash,
        params.senderVerified,
        params.email.auth.spfPass,
        params.email.auth.dkimPass,
        params.email.auth.dmarcPass,
        params.status,
        params.rejectionReason,
        params.attachmentCount,
        params.now,
        params.rawExpiresAt,
        params.status === "accepted" ? null : params.now,
      ],
    );
    return rows[0].id;
  }

  async listInboundDeliveries(accountId: string): Promise<InboundDeliverySummary[]> {
    const { rows } = await this.pool.query<{
      id: string;
      provider: string;
      status: string;
      rejection_reason: string | null;
      attachment_count: number;
      received_at: Date;
    }>(
      `SELECT id, provider, status, rejection_reason, attachment_count, received_at
       FROM inbound_deliveries
       WHERE account_id = $1
       ORDER BY received_at DESC
       LIMIT 30`,
      [accountId],
    );
    return rows.map((r) => ({
      id: r.id,
      provider: r.provider,
      status: r.status,
      rejectionReason: r.rejection_reason,
      attachmentCount: r.attachment_count,
      receivedAt: r.received_at.toISOString(),
    }));
  }

  // ==========================================================================
  // C-30: LLM OCR Extraction Execution
  // ==========================================================================

  async requestExtraction(accountId: string, documentId: string): Promise<DocumentSummary> {
    void this.ocrExtractor;
    void this.storage;
    const acct = await this.loadAccountReceiptMeta(this.pool, accountId);
    if (!acct.ocr_consent_accepted_at) {
      throw new ForbiddenException({
        error: "ocr_consent_required",
        message: "Please accept AI OCR consent before scanning documents.",
      });
    }
    const existing = await this.pool.query<{ id: string }>(
      "SELECT id FROM documents WHERE account_id = $1 AND id = $2",
      [accountId, documentId],
    );
    if (!existing.rowCount) throw new NotFoundException();

    const now = this.now();
    await transaction(this.pool, async (db) => {
      await db.query(
        `UPDATE documents
         SET ocr_status = 'queued', ocr_error_code = NULL, ocr_error_message = NULL
         WHERE account_id = $1 AND id = $2`,
        [accountId, documentId],
      );
      await db.query(
        `INSERT INTO extraction_jobs (account_id, document_id, state, created_at)
         VALUES ($1, $2, 'queued', $3)`,
        [accountId, documentId, now],
      );
    });

    await this.runExtractionForDocument(accountId, documentId);
    return this.getDocument(accountId, documentId);
  }

  async runExtractionForDocument(
    accountId: string,
    documentId: string,
    emailTextContext?: string,
  ): Promise<string | null> {
    const extractor = this.ocrExtractor;
    const storage = this.storage;
    const correlationId = randomUUID();
    const now = this.now();

    // Enforce per-account daily OCR rate limit (cost protection)
    const quotaRes = await this.pool.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM extraction_jobs
       WHERE account_id = $1
         AND state IN ('reading', 'ready', 'failed')
         AND created_at >= $2`,
      [accountId, new Date(now.getTime() - 24 * 60 * 60 * 1000)],
    );
    if ((quotaRes.rows[0]?.count ?? 0) >= this.dailyOcrLimit) {
      await this.markExtractionFailed(
        accountId,
        documentId,
        null,
        "daily_limit_exceeded",
        "Daily OCR scanning limit reached. You can still enter bill details manually.",
      );
      return null;
    }

    const docRes = await this.pool.query<{
      storage_key: string;
      mime_type: "image/jpeg" | "image/png" | "application/pdf";
      original_filename: string;
    }>(
      `SELECT storage_key, mime_type, original_filename
       FROM documents WHERE account_id = $1 AND id = $2`,
      [accountId, documentId],
    );
    if (!docRes.rowCount) return null;
    const doc = docRes.rows[0];

    const jobRes = await this.pool.query<{ id: string }>(
      `SELECT id FROM extraction_jobs
       WHERE account_id = $1 AND document_id = $2
       ORDER BY created_at DESC LIMIT 1`,
      [accountId, documentId],
    );
    const jobId = jobRes.rows[0]?.id ?? null;

    // Transition to 'reading'
    await transaction(this.pool, async (db) => {
      await db.query(
        "UPDATE documents SET ocr_status = 'reading', ocr_error_code = NULL, ocr_error_message = NULL WHERE account_id = $1 AND id = $2",
        [accountId, documentId],
      );
      if (jobId) {
        await db.query(
          `UPDATE extraction_jobs
           SET state = 'reading', attempt = attempt + 1, started_at = $2
           WHERE id = $1`,
          [jobId, now],
        );
      }
    });

    try {
      const bytes = await storage.get(doc.storage_key);
      if (!bytes) {
        await this.markExtractionFailed(
          accountId,
          documentId,
          jobId,
          "file_missing",
          "Document file could not be read from storage.",
        );
        return null;
      }
      const output = await extractor.extract({
        documentId,
        mimeType: doc.mime_type,
        bytes,
        filename: doc.original_filename,
        emailTextContext,
      });

      const validated = validateExtractionPayload(output.rawPayload);
      if (!validated.ok) {
        await this.markExtractionFailed(
          accountId,
          documentId,
          jobId,
          validated.code,
          validated.reason,
        );
        return null;
      }

      const data = validated.data;
      const finishedAt = this.now();

      const candidateId = await transaction(this.pool, async (db) => {
        const inserted = await db.query<{ id: string }>(
          `INSERT INTO receipt_candidates (
            account_id, document_id, state, document_type,
            extracted_name, extracted_amount_minor, extracted_currency,
            extracted_cycle, extracted_cycle_interval,
            extracted_due_date, extracted_paid_date, extracted_trial_end_date,
            extracted_reference, fields_meta, model_id, prompt_version,
            created_at, updated_at
          ) VALUES (
            $1,$2,'awaiting_review',$3,
            $4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16
          ) RETURNING id`,
          [
            accountId,
            documentId,
            data.documentType,
            data.name,
            data.amountInMinorUnits,
            data.currency,
            data.cycle,
            data.cycleInterval,
            data.dueDate,
            data.paidDate,
            data.trialEndDate,
            data.referenceNumber,
            JSON.stringify(data.fieldsMeta),
            output.modelId,
            output.promptVersion,
            finishedAt,
          ],
        );

        await db.query(
          `UPDATE documents
           SET ocr_status = 'ready', ocr_error_code = NULL, ocr_error_message = NULL
           WHERE account_id = $1 AND id = $2`,
          [accountId, documentId],
        );
        if (jobId) {
          await db.query(
            `UPDATE extraction_jobs
             SET state = 'ready', model_id = $2, prompt_version = $3,
                 input_tokens = $4, output_tokens = $5, finished_at = $6
             WHERE id = $1`,
            [
              jobId,
              output.modelId,
              output.promptVersion,
              output.inputTokens ?? null,
              output.outputTokens ?? null,
              finishedAt,
            ],
          );
        }
        return inserted.rows[0].id;
      });

      this.log({
        event: "ocr_extraction_ready",
        correlationId,
        accountHash: hashIdentifier(accountId),
        documentId,
        candidateId,
        status: "ready",
      });

      return candidateId;
    } catch (error) {
      const code =
        error instanceof Error && error.message.startsWith("UNREADABLE_DOCUMENT")
          ? "unreadable_document"
          : "ocr_provider_error";
      const message =
        code === "unreadable_document"
          ? "Could not read bill details from this file. You can enter them manually."
          : "OCR extraction failed. Please try again or enter details manually.";
      await this.markExtractionFailed(accountId, documentId, jobId, code, message);
      this.log({
        event: "ocr_extraction_failed",
        correlationId,
        accountHash: hashIdentifier(accountId),
        documentId,
        status: "failed",
        errorCode: code,
      });
      return null;
    }
  }

  private async markExtractionFailed(
    accountId: string,
    documentId: string,
    jobId: string | null,
    errorCode: string,
    errorMessage: string,
  ): Promise<void> {
    const finishedAt = this.now();
    await transaction(this.pool, async (db) => {
      await db.query(
        `UPDATE documents
         SET ocr_status = 'failed', ocr_error_code = $3, ocr_error_message = $4
         WHERE account_id = $1 AND id = $2`,
        [accountId, documentId, errorCode, errorMessage],
      );
      if (jobId) {
        await db.query(
          `UPDATE extraction_jobs
           SET state = 'failed', error_code = $2, error_message = $3, finished_at = $4
           WHERE id = $1`,
          [jobId, errorCode, errorMessage, finishedAt],
        );
      }
    });
  }

  async processPendingExtractions(limit = 20): Promise<number> {
    const { rows } = await this.pool.query<{
      account_id: string;
      document_id: string;
    }>(
      `SELECT account_id, document_id
       FROM extraction_jobs
       WHERE state = 'queued'
       ORDER BY created_at ASC
       LIMIT $1`,
      [limit],
    );
    let processed = 0;
    for (const row of rows) {
      await this.runExtractionForDocument(row.account_id, row.document_id);
      processed += 1;
    }
    return processed;
  }

  // ==========================================================================
  // C-31: Review & Confirm Before Saving
  // ==========================================================================

  private async loadAccountBillsForMatching(accountId: string) {
    const { rows } = await this.pool.query<{
      id: string;
      name: string;
      amountInMinorUnits: number;
      currency: "THB" | "USD";
      cycle: BillingCycle;
      nextBillingDate: string | null;
      version: number;
    }>(
      `SELECT id, name, amount_in_minor_units::float8 AS "amountInMinorUnits",
              currency, cycle, next_billing_date::text AS "nextBillingDate", version
       FROM subscriptions
       WHERE account_id = $1
       ORDER BY name ASC`,
      [accountId],
    );
    return rows.map((r) => ({ ...r, nextBillingDate: r.nextBillingDate ?? "" }));
  }

  private mapCandidateRow(
    row: {
      id: string;
      document_id: string;
      original_filename: string;
      mime_type: string;
      source: "upload" | "email";
      state: "awaiting_review" | "confirmed" | "skipped";
      document_type: DocumentType | null;
      extracted_name: string | null;
      extracted_amount_minor: number | null;
      extracted_currency: "THB" | "USD" | null;
      extracted_cycle: BillingCycle | null;
      extracted_cycle_interval: number | null;
      extracted_due_date: string | null;
      extracted_paid_date: string | null;
      extracted_trial_end_date: string | null;
      extracted_reference: string | null;
      fields_meta: Partial<Record<ExtractionFieldKey, ValidatedFieldMeta>>;
      model_id: string | null;
      prompt_version: string | null;
      confirmed_subscription_id: string | null;
      version: number;
      created_at: Date;
    },
    existingBills: Awaited<ReturnType<ReceiptOcrService["loadAccountBillsForMatching"]>>,
  ): CandidateView {
    const suggestedMatches =
      row.state === "awaiting_review"
        ? findMatchingBills(
            {
              name: row.extracted_name,
              currency: row.extracted_currency,
              cycle: row.extracted_cycle,
              amountInMinorUnits: row.extracted_amount_minor,
            },
            existingBills,
          )
        : [];

    return {
      id: row.id,
      documentId: row.document_id,
      documentFilename: row.original_filename,
      documentMimeType: row.mime_type,
      documentSource: row.source,
      state: row.state,
      documentType: row.document_type,
      extracted: {
        name: row.extracted_name,
        amountInMinorUnits: row.extracted_amount_minor,
        currency: row.extracted_currency,
        cycle: row.extracted_cycle,
        cycleInterval: row.extracted_cycle_interval,
        dueDate: row.extracted_due_date,
        paidDate: row.extracted_paid_date,
        trialEndDate: row.extracted_trial_end_date,
        referenceNumber: row.extracted_reference,
        documentType: row.document_type,
      },
      fieldsMeta: row.fields_meta ?? {},
      modelId: row.model_id,
      promptVersion: row.prompt_version,
      confirmedSubscriptionId: row.confirmed_subscription_id,
      version: row.version,
      createdAt: row.created_at.toISOString(),
      suggestedMatches,
    };
  }

  async listCandidates(accountId: string, state?: string): Promise<CandidateView[]> {
    const params: unknown[] = [accountId];
    let filterSql = "";
    if (state) {
      if (state !== "awaiting_review" && state !== "confirmed" && state !== "skipped") {
        throw new BadRequestException("Invalid candidate state");
      }
      params.push(state);
      filterSql = `AND rc.state = $${params.length}`;
    }

    const { rows } = await this.pool.query(
      `SELECT rc.id, rc.document_id, d.original_filename, d.mime_type, d.source,
              rc.state, rc.document_type,
              rc.extracted_name,
              rc.extracted_amount_minor::float8 AS extracted_amount_minor,
              rc.extracted_currency,
              rc.extracted_cycle,
              rc.extracted_cycle_interval,
              rc.extracted_due_date::text AS extracted_due_date,
              rc.extracted_paid_date::text AS extracted_paid_date,
              rc.extracted_trial_end_date::text AS extracted_trial_end_date,
              rc.extracted_reference,
              rc.fields_meta,
              rc.model_id,
              rc.prompt_version,
              rc.confirmed_subscription_id,
              rc.version,
              rc.created_at
       FROM receipt_candidates rc
       JOIN documents d
         ON d.account_id = rc.account_id AND d.id = rc.document_id
       WHERE rc.account_id = $1 ${filterSql}
       ORDER BY rc.created_at DESC, rc.id DESC`,
      params,
    );

    const bills = await this.loadAccountBillsForMatching(accountId);
    return rows.map((row) => this.mapCandidateRow(row, bills));
  }

  async getCandidate(accountId: string, candidateId: string): Promise<CandidateView> {
    const { rows } = await this.pool.query(
      `SELECT rc.id, rc.document_id, d.original_filename, d.mime_type, d.source,
              rc.state, rc.document_type,
              rc.extracted_name,
              rc.extracted_amount_minor::float8 AS extracted_amount_minor,
              rc.extracted_currency,
              rc.extracted_cycle,
              rc.extracted_cycle_interval,
              rc.extracted_due_date::text AS extracted_due_date,
              rc.extracted_paid_date::text AS extracted_paid_date,
              rc.extracted_trial_end_date::text AS extracted_trial_end_date,
              rc.extracted_reference,
              rc.fields_meta,
              rc.model_id,
              rc.prompt_version,
              rc.confirmed_subscription_id,
              rc.version,
              rc.created_at
       FROM receipt_candidates rc
       JOIN documents d
         ON d.account_id = rc.account_id AND d.id = rc.document_id
       WHERE rc.account_id = $1 AND rc.id = $2`,
      [accountId, candidateId],
    );
    if (!rows.length) throw new NotFoundException();
    const bills = await this.loadAccountBillsForMatching(accountId);
    return this.mapCandidateRow(rows[0], bills);
  }

  async decideCandidate(
    accountId: string,
    candidateId: string,
    input: CandidateDecisionInput,
  ): Promise<{
    candidate: CandidateView;
    subscription: SubscriptionRow | null;
    paymentRecorded: boolean;
  }> {
    if (
      input.action !== "create" &&
      input.action !== "update" &&
      input.action !== "skip"
    ) {
      throw new BadRequestException("Invalid action");
    }
    if (
      typeof input.candidateVersion !== "number" ||
      !Number.isSafeInteger(input.candidateVersion) ||
      input.candidateVersion < 1
    ) {
      throw new BadRequestException("candidateVersion is required");
    }

    const now = this.now();

    const outcome = await transaction(this.pool, async (db) => {
      const candRes = await db.query<{
        id: string;
        document_id: string;
        state: "awaiting_review" | "confirmed" | "skipped";
        extracted_name: string | null;
        extracted_amount_minor: number | null;
        extracted_currency: "THB" | "USD" | null;
        extracted_cycle: BillingCycle | null;
        extracted_due_date: string | null;
        extracted_paid_date: string | null;
        extracted_trial_end_date: string | null;
        version: number;
      }>(
        `SELECT id, document_id, state,
                extracted_name,
                extracted_amount_minor::float8 AS extracted_amount_minor,
                extracted_currency,
                extracted_cycle,
                extracted_due_date::text AS extracted_due_date,
                extracted_paid_date::text AS extracted_paid_date,
                extracted_trial_end_date::text AS extracted_trial_end_date,
                version
         FROM receipt_candidates
         WHERE account_id = $1 AND id = $2
         FOR UPDATE`,
        [accountId, candidateId],
      );
      if (!candRes.rowCount) throw new NotFoundException();
      const cand = candRes.rows[0];

      if (cand.state !== "awaiting_review") {
        throw new ConflictException("Candidate has already been decided");
      }
      if (cand.version !== input.candidateVersion) {
        throw new HttpException("Reload the latest candidate version", 412);
      }

      if (input.action === "skip") {
        await db.query(
          `UPDATE receipt_candidates
           SET state = 'skipped', version = version + 1, updated_at = $3
           WHERE account_id = $1 AND id = $2`,
          [accountId, candidateId, now],
        );
        await db.query(
          `INSERT INTO candidate_decisions (
            account_id, candidate_id, action, edited_fields, total_fields_reviewed, decided_at
          ) VALUES ($1, $2, 'skip', '{}', 0, $3)`,
          [accountId, candidateId, now],
        );
        return { subscription: null as SubscriptionRow | null, paymentRecorded: false };
      }

      if (!input.fields || typeof input.fields !== "object") {
        throw new BadRequestException("fields are required when confirming");
      }
      const data = validateDecisionBillFields(input.fields);

      let savedSubscription: SubscriptionRow;
      let paymentRecorded = false;

      if (input.action === "create") {
        const createdRes = await db.query<SubscriptionRow>(
          `INSERT INTO subscriptions (
            account_id, name, amount_in_minor_units, currency, cycle,
            category, logo, reminders_enabled,
            next_billing_date, next_billing_date_source, trial_end_date,
            cycle_interval, installments_total, installments_paid, variable_recent_amounts,
            billing_anchor_day
          ) VALUES ($1,$2,$3,$4,$5,$6,NULL,true,$7,$8,$9,$10,$11,$12,$13,$14)
          RETURNING ${subscriptionColumns}`,
          [
            accountId,
            data.name,
            data.amountInMinorUnits,
            data.currency,
            data.cycle,
            data.category,
            data.nextBillingDate,
            data.nextBillingDate ? "user-confirmed" : null,
            data.trialEndDate,
            data.cycleInterval,
            data.installmentsTotal,
            data.installmentsPaid,
            data.variableRecentAmounts,
            resolveBillingAnchorDay(data.nextBillingDate, data.cycle),
          ],
        );
        const created = createdRes.rows[0];
        if (data.customDates?.length) {
          for (let pos = 0; pos < data.customDates.length; pos++) {
            const entry = data.customDates[pos];
            await db.query(
              `INSERT INTO subscription_custom_dates
                (account_id, subscription_id, due_month, due_day, amount_in_minor_units, position)
               VALUES ($1,$2,$3,$4,$5,$6)`,
              [accountId, created.id, entry.month, entry.day, entry.amountInMinorUnits, pos],
            );
          }
        }
        await replaceReminderOffsets(db, accountId, created.id, [...DEFAULT_REMINDER_OFFSETS]);
        await syncSubscriptionReminders(db, accountId, created.id, now);
        savedSubscription = await hydrateSubscriptionRow(db, accountId, created);
      } else {
        // action === "update"
        const targetId = input.targetSubscriptionId;
        if (
          typeof targetId !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            targetId,
          )
        ) {
          throw new BadRequestException("Valid targetSubscriptionId is required for update");
        }
        const current = await loadOwnedSubscription(db, accountId, targetId, true);
        if (
          typeof input.targetSubscriptionVersion !== "number" ||
          current.version !== input.targetSubscriptionVersion
        ) {
          throw new HttpException("Reload the current bill version before updating", 412);
        }

        const updatedRes = await db.query<SubscriptionRow>(
          `UPDATE subscriptions
           SET name = $3,
               amount_in_minor_units = $4,
               currency = $5,
               cycle = $6,
               category = $7,
               next_billing_date = $8,
               next_billing_date_source = $9,
               trial_end_date = $10,
               cycle_interval = $11,
               installments_total = $12,
               installments_paid = $13,
               variable_recent_amounts = $14,
               billing_anchor_day = $15,
               version = version + 1,
               updated_at = $16
           WHERE account_id = $1 AND id = $2
           RETURNING ${subscriptionColumns}`,
          [
            accountId,
            targetId,
            data.name,
            data.amountInMinorUnits,
            data.currency,
            data.cycle,
            data.category,
            data.nextBillingDate,
            data.nextBillingDate ? "user-confirmed" : null,
            data.trialEndDate,
            data.cycleInterval,
            data.installmentsTotal,
            data.installmentsPaid,
            data.variableRecentAmounts,
            resolveBillingAnchorDay(data.nextBillingDate, data.cycle, current),
            now,
          ],
        );
        if (data.cycle === "custom_dates" && data.customDates) {
          await db.query(
            "DELETE FROM subscription_custom_dates WHERE account_id = $1 AND subscription_id = $2",
            [accountId, targetId],
          );
          for (let pos = 0; pos < data.customDates.length; pos++) {
            const entry = data.customDates[pos];
            await db.query(
              `INSERT INTO subscription_custom_dates
                (account_id, subscription_id, due_month, due_day, amount_in_minor_units, position)
               VALUES ($1,$2,$3,$4,$5,$6)`,
              [accountId, targetId, entry.month, entry.day, entry.amountInMinorUnits, pos],
            );
          }
        }
        await syncSubscriptionReminders(db, accountId, targetId, now);
        savedSubscription = await hydrateSubscriptionRow(db, accountId, updatedRes.rows[0]);
      }

      // Optionally record payment history when paidOn is explicitly confirmed
      // (without altering next_billing_date — paid date NEVER becomes next due date automatically!)
      if (data.recordPayment && data.paidOn) {
        await db.query(
          `INSERT INTO payments (
            account_id, subscription_id, scheduled_due_date, paid_on,
            amount_in_minor_units, currency,
            previous_next_billing_date, previous_next_billing_date_source,
            previous_installments_paid, previous_variable_recent_amounts,
            created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            accountId,
            savedSubscription.id,
            null,
            data.paidOn,
            data.amountInMinorUnits,
            data.currency,
            savedSubscription.nextBillingDate,
            savedSubscription.nextBillingDateSource,
            savedSubscription.installmentsPaid,
            savedSubscription.variableRecentAmounts,
            now,
          ],
        );
        paymentRecorded = true;
      }

      // Link document to the created/updated subscription
      await db.query(
        `UPDATE documents
         SET subscription_id = $3
         WHERE account_id = $1 AND id = $2`,
        [accountId, cand.document_id, savedSubscription.id],
      );

      // Mark candidate confirmed
      await db.query(
        `UPDATE receipt_candidates
         SET state = 'confirmed',
             confirmed_subscription_id = $3,
             version = version + 1,
             updated_at = $4
         WHERE account_id = $1 AND id = $2`,
        [accountId, candidateId, savedSubscription.id, now],
      );

      // Record edited-field metrics for C-32
      const diff = computeEditedFields(
        {
          name: cand.extracted_name,
          amountInMinorUnits: cand.extracted_amount_minor,
          currency: cand.extracted_currency,
          cycle: cand.extracted_cycle,
          dueDate: cand.extracted_due_date,
          paidDate: cand.extracted_paid_date,
          trialEndDate: cand.extracted_trial_end_date,
        },
        {
          name: data.name,
          amountInMinorUnits: data.amountInMinorUnits,
          currency: data.currency,
          cycle: data.cycle,
          nextBillingDate: data.nextBillingDate,
          paidOn: data.paidOn,
          trialEndDate: data.trialEndDate,
        },
      );

      await db.query(
        `INSERT INTO candidate_decisions (
          account_id, candidate_id, action, target_subscription_id,
          edited_fields, total_fields_reviewed, decided_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          accountId,
          candidateId,
          input.action,
          savedSubscription.id,
          diff.editedFields,
          diff.totalFieldsReviewed,
          now,
        ],
      );

      return { subscription: savedSubscription, paymentRecorded };
    });

    const candidate = await this.getCandidate(accountId, candidateId);
    return {
      candidate,
      subscription: outcome.subscription,
      paymentRecorded: outcome.paymentRecorded,
    };
  }

  // ==========================================================================
  // C-32: Live User Fix-Rate Metrics
  // ==========================================================================

  async getFixRateMetrics(accountId: string): Promise<
    UserFixRateStats & { confirmedCount: number; skippedCount: number }
  > {
    const { rows } = await this.pool.query<{
      action: string;
      edited_fields: string[];
      total_fields_reviewed: number;
    }>(
      `SELECT action, edited_fields, total_fields_reviewed
       FROM candidate_decisions
       WHERE account_id = $1`,
      [accountId],
    );

    const confirmed = rows.filter((r) => r.action === "create" || r.action === "update");
    const skipped = rows.filter((r) => r.action === "skip");
    const stats = computeUserFixRate(
      confirmed.map((r) => ({
        editedFields: r.edited_fields ?? [],
        totalFieldsReviewed: r.total_fields_reviewed,
      })),
    );

    return {
      ...stats,
      decisionsCount: rows.length,
      confirmedCount: confirmed.length,
      skippedCount: skipped.length,
    };
  }
}
