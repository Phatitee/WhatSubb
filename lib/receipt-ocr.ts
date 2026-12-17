import {
  isBillingCycle,
  isValidBillingDate,
  isValidMinorAmount,
  maxCycleInterval,
  type Bill,
  type BillCategory,
  type BillingCycle,
} from "./bills";

export const SUPPORTED_DOCUMENT_MIMES = [
  "image/jpeg",
  "image/png",
  "application/pdf",
] as const;

export type SupportedDocumentMime = (typeof SUPPORTED_DOCUMENT_MIMES)[number];

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_PDF_PAGES = 10;
export const UNCERTAIN_CONFIDENCE_THRESHOLD = 0.75;
export const OCR_CONSENT_VERSION = "v1-2026-12";

export type DocumentRejectionCode =
  | "empty_file"
  | "file_too_large"
  | "unsupported_type"
  | "pdf_encrypted"
  | "pdf_javascript"
  | "pdf_too_many_pages";

export type DocumentValidationResult =
  | {
      ok: true;
      mimeType: SupportedDocumentMime;
      sizeBytes: number;
      pageCount: number | null;
    }
  | {
      ok: false;
      code: DocumentRejectionCode;
      reason: string;
    };

export const DOCUMENT_TYPES = [
  "receipt",
  "insurance_policy",
  "vehicle_tax",
  "other",
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export function isDocumentType(value: unknown): value is DocumentType {
  return (
    typeof value === "string" &&
    (DOCUMENT_TYPES as readonly string[]).includes(value)
  );
}

/**
 * Inspect magic bytes (never trusting file extension or Content-Type header)
 * to detect JPEG, PNG, or PDF.
 */
export function detectMagicMime(bytes: Uint8Array): SupportedDocumentMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  ) {
    return "application/pdf";
  }
  return null;
}

/**
 * Lightweight structural scan of PDF bytes to reject encrypted PDFs,
 * embedded JavaScript actions, and overly large page counts.
 */
function inspectPdfSafety(bytes: Uint8Array): {
  encrypted: boolean;
  hasJavaScript: boolean;
  pageCount: number;
} {
  // Decode as latin1 so every byte maps 1:1 to a code unit without corrupting ASCII PDF tokens
  let latin1 = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    latin1 += String.fromCharCode(...slice);
  }
  const encrypted = /\/Encrypt\b/.test(latin1);
  const hasJavaScript =
    /\/JavaScript\b/.test(latin1) ||
    /\/JS\b/.test(latin1) ||
    (/\/OpenAction\b/.test(latin1) && /\/Launch\b|\/URI\b|\/SubmitForm\b/.test(latin1));
  // Count individual /Type /Page dictionary markers (excluding /Type /Pages)
  const pageMatches = latin1.match(/\/Type\s*\/Page\b(?!s)/g);
  const pageCount = pageMatches ? pageMatches.length : 1;
  return { encrypted, hasJavaScript, pageCount };
}

export function validateDocumentBytes(
  bytes: Uint8Array,
  options: { maxBytes?: number; maxPdfPages?: number } = {},
): DocumentValidationResult {
  const maxBytes = options.maxBytes ?? MAX_DOCUMENT_BYTES;
  const maxPdfPages = options.maxPdfPages ?? MAX_PDF_PAGES;

  if (bytes.length === 0) {
    return {
      ok: false,
      code: "empty_file",
      reason: "File is empty.",
    };
  }
  if (bytes.length > maxBytes) {
    const maxMb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
    return {
      ok: false,
      code: "file_too_large",
      reason: `File exceeds the ${maxMb} MB size limit.`,
    };
  }

  const mimeType = detectMagicMime(bytes);
  if (!mimeType) {
    return {
      ok: false,
      code: "unsupported_type",
      reason: "Only JPEG, PNG, and PDF files are supported.",
    };
  }

  if (mimeType === "application/pdf") {
    const pdf = inspectPdfSafety(bytes);
    if (pdf.encrypted) {
      return {
        ok: false,
        code: "pdf_encrypted",
        reason: "Encrypted or password-protected PDF files are not supported.",
      };
    }
    if (pdf.hasJavaScript) {
      return {
        ok: false,
        code: "pdf_javascript",
        reason: "PDF files containing JavaScript or active launch actions are rejected.",
      };
    }
    if (pdf.pageCount > maxPdfPages) {
      return {
        ok: false,
        code: "pdf_too_many_pages",
        reason: `PDF has ${pdf.pageCount} pages, exceeding the ${maxPdfPages}-page limit.`,
      };
    }
    return { ok: true, mimeType, sizeBytes: bytes.length, pageCount: pdf.pageCount };
  }

  return { ok: true, mimeType, sizeBytes: bytes.length, pageCount: 1 };
}

export function sanitizeFilename(raw: unknown): string {
  if (typeof raw !== "string") return "document";
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "document";
  return cleaned.slice(0, 200);
}

// ============================================================================
// C-30 & C-31: Structured OCR Extraction Schema, Validation & Uncertainty Rules
// ============================================================================

export type ExtractionFieldKey =
  | "name"
  | "amountInMinorUnits"
  | "currency"
  | "cycle"
  | "cycleInterval"
  | "dueDate"
  | "paidDate"
  | "trialEndDate"
  | "referenceNumber"
  | "documentType";

export interface RawExtractedField<T = unknown> {
  value: T | null;
  confidence: number;
  evidence: string | null;
  page?: number | null;
}

export interface RawExtractionPayload {
  name?: RawExtractedField<string>;
  amountInMinorUnits?: RawExtractedField<number>;
  currency?: RawExtractedField<string>;
  cycle?: RawExtractedField<string>;
  cycleInterval?: RawExtractedField<number>;
  dueDate?: RawExtractedField<string>;
  paidDate?: RawExtractedField<string>;
  trialEndDate?: RawExtractedField<string>;
  referenceNumber?: RawExtractedField<string>;
  documentType?: RawExtractedField<string>;
}

export interface ValidatedFieldMeta {
  confidence: number;
  evidence: string | null;
  page: number | null;
  uncertain: boolean;
  uncertaintyReason: string | null;
}

export interface ValidatedExtraction {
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
  fieldsMeta: Record<ExtractionFieldKey, ValidatedFieldMeta>;
}

export type ExtractionValidationOutcome =
  | { ok: true; data: ValidatedExtraction }
  | { ok: false; code: "invalid_schema"; reason: string };

const ALL_FIELD_KEYS: readonly ExtractionFieldKey[] = [
  "name",
  "amountInMinorUnits",
  "currency",
  "cycle",
  "cycleInterval",
  "dueDate",
  "paidDate",
  "trialEndDate",
  "referenceNumber",
  "documentType",
];

function clampConfidence(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  if (raw < 0 || raw > 1) return null;
  return Math.round(raw * 1000) / 1000;
}

function cleanEvidence(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return null;
  const trimmed = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim();
  return trimmed ? trimmed.slice(0, 300) : null;
}

function cleanPage(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1 && raw <= 999) {
    return raw;
  }
  return null;
}

function parseRawFieldShell(raw: unknown): {
  valid: boolean;
  value: unknown;
  confidence: number;
  evidence: string | null;
  page: number | null;
} {
  if (raw === undefined || raw === null) {
    return { valid: true, value: null, confidence: 0, evidence: null, page: null };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, value: null, confidence: 0, evidence: null, page: null };
  }
  const obj = raw as Record<string, unknown>;
  const confidence = obj.confidence === undefined ? 0 : clampConfidence(obj.confidence);
  if (confidence === null) {
    return { valid: false, value: null, confidence: 0, evidence: null, page: null };
  }
  if (
    obj.evidence !== undefined &&
    obj.evidence !== null &&
    typeof obj.evidence !== "string"
  ) {
    return { valid: false, value: null, confidence: 0, evidence: null, page: null };
  }
  return {
    valid: true,
    value: obj.value === undefined ? null : obj.value,
    confidence,
    evidence: cleanEvidence(obj.evidence),
    page: cleanPage(obj.page),
  };
}

function makeFieldMeta(
  hasValue: boolean,
  confidence: number,
  evidence: string | null,
  page: number | null,
  overrideReason?: string | null,
): ValidatedFieldMeta {
  if (overrideReason) {
    return {
      confidence: hasValue ? confidence : 0,
      evidence,
      page,
      uncertain: true,
      uncertaintyReason: overrideReason,
    };
  }
  if (!hasValue) {
    return {
      confidence: 0,
      evidence: null,
      page: null,
      uncertain: false,
      uncertaintyReason: null,
    };
  }
  if (!evidence) {
    return {
      confidence,
      evidence: null,
      page,
      uncertain: true,
      uncertaintyReason: "missing_evidence",
    };
  }
  if (confidence < UNCERTAIN_CONFIDENCE_THRESHOLD) {
    return {
      confidence,
      evidence,
      page,
      uncertain: true,
      uncertaintyReason: "low_confidence",
    };
  }
  return {
    confidence,
    evidence,
    page,
    uncertain: false,
    uncertaintyReason: null,
  };
}

/**
 * Validates raw LLM OCR JSON output against the strict schema and WhatSubb
 * domain rules (`lib/bills.ts`). Never guesses missing fields, flags low-confidence
 * or rule-violating fields as uncertain, and rejects malformed schemas.
 */
export function validateExtractionPayload(raw: unknown): ExtractionValidationOutcome {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      code: "invalid_schema",
      reason: "OCR output must be a JSON object.",
    };
  }
  const record = raw as Record<string, unknown>;
  const shells = {} as Record<ExtractionFieldKey, ReturnType<typeof parseRawFieldShell>>;

  for (const key of ALL_FIELD_KEYS) {
    const shell = parseRawFieldShell(record[key]);
    if (!shell.valid) {
      return {
        ok: false,
        code: "invalid_schema",
        reason: `Malformed field structure for "${key}".`,
      };
    }
    shells[key] = shell;
  }

  const fieldsMeta = {} as Record<ExtractionFieldKey, ValidatedFieldMeta>;

  // name
  let name: string | null = null;
  {
    const s = shells.name;
    if (s.value !== null) {
      if (typeof s.value === "string" && s.value.trim() && !s.value.includes("\0")) {
        const trimmed = s.value.trim().slice(0, 120);
        name = trimmed;
        fieldsMeta.name = makeFieldMeta(true, s.confidence, s.evidence, s.page);
      } else {
        fieldsMeta.name = makeFieldMeta(false, s.confidence, s.evidence, s.page, "invalid_name");
      }
    } else {
      fieldsMeta.name = makeFieldMeta(false, 0, null, null);
    }
  }

  // amountInMinorUnits (must be positive safe integer minor units, never float)
  let amountInMinorUnits: number | null = null;
  {
    const s = shells.amountInMinorUnits;
    if (s.value !== null) {
      if (isValidMinorAmount(s.value)) {
        amountInMinorUnits = s.value;
        fieldsMeta.amountInMinorUnits = makeFieldMeta(true, s.confidence, s.evidence, s.page);
      } else {
        fieldsMeta.amountInMinorUnits = makeFieldMeta(
          false,
          s.confidence,
          s.evidence,
          s.page,
          "invalid_amount",
        );
      }
    } else {
      fieldsMeta.amountInMinorUnits = makeFieldMeta(false, 0, null, null);
    }
  }

  // currency (only THB or USD supported)
  let currency: "THB" | "USD" | null = null;
  {
    const s = shells.currency;
    if (s.value !== null) {
      const normalized = typeof s.value === "string" ? s.value.trim().toUpperCase() : "";
      if (normalized === "THB" || normalized === "USD") {
        currency = normalized;
        fieldsMeta.currency = makeFieldMeta(true, s.confidence, s.evidence, s.page);
      } else {
        fieldsMeta.currency = makeFieldMeta(
          false,
          s.confidence,
          s.evidence,
          s.page,
          "unsupported_currency",
        );
      }
    } else {
      fieldsMeta.currency = makeFieldMeta(false, 0, null, null);
    }
  }

  // cycle
  let cycle: BillingCycle | null = null;
  {
    const s = shells.cycle;
    if (s.value !== null) {
      if (isBillingCycle(s.value)) {
        cycle = s.value;
        fieldsMeta.cycle = makeFieldMeta(true, s.confidence, s.evidence, s.page);
      } else {
        fieldsMeta.cycle = makeFieldMeta(
          false,
          s.confidence,
          s.evidence,
          s.page,
          "invalid_cycle",
        );
      }
    } else {
      fieldsMeta.cycle = makeFieldMeta(false, 0, null, null);
    }
  }

  // cycleInterval
  let cycleInterval: number | null = null;
  {
    const s = shells.cycleInterval;
    if (s.value !== null) {
      if (
        typeof s.value === "number" &&
        Number.isSafeInteger(s.value) &&
        s.value >= 2 &&
        s.value <= maxCycleInterval &&
        (cycle === "every_n_months" || cycle === "every_n_years")
      ) {
        cycleInterval = s.value;
        fieldsMeta.cycleInterval = makeFieldMeta(true, s.confidence, s.evidence, s.page);
      } else {
        fieldsMeta.cycleInterval = makeFieldMeta(
          false,
          s.confidence,
          s.evidence,
          s.page,
          "invalid_cycle_interval",
        );
      }
    } else {
      fieldsMeta.cycleInterval = makeFieldMeta(false, 0, null, null);
    }
  }

  // Calendar dates: dueDate, paidDate, trialEndDate (ALWAYS kept separate!)
  const parseDateField = (
    key: "dueDate" | "paidDate" | "trialEndDate",
  ): string | null => {
    const s = shells[key];
    if (s.value === null) {
      fieldsMeta[key] = makeFieldMeta(false, 0, null, null);
      return null;
    }
    if (
      typeof s.value === "string" &&
      s.value.length === 10 &&
      !s.value.startsWith("0000") &&
      isValidBillingDate(s.value)
    ) {
      fieldsMeta[key] = makeFieldMeta(true, s.confidence, s.evidence, s.page);
      return s.value;
    }
    fieldsMeta[key] = makeFieldMeta(false, s.confidence, s.evidence, s.page, "invalid_date");
    return null;
  };

  let dueDate = parseDateField("dueDate");
  const paidDate = parseDateField("paidDate");
  const trialEndDate = parseDateField("trialEndDate");

  // C-31 guardrail: if an extractor accidentally copied paidDate into dueDate
  // with the exact same paid-only evidence quote, clear dueDate and flag uncertain
  // so a paid date alone NEVER silently becomes the next due date.
  if (
    dueDate &&
    paidDate &&
    dueDate === paidDate &&
    fieldsMeta.dueDate.evidence &&
    fieldsMeta.paidDate.evidence &&
    fieldsMeta.dueDate.evidence.toLowerCase() === fieldsMeta.paidDate.evidence.toLowerCase()
  ) {
    dueDate = null;
    fieldsMeta.dueDate = makeFieldMeta(
      false,
      0,
      fieldsMeta.paidDate.evidence,
      fieldsMeta.paidDate.page,
      "paid_date_not_due_date",
    );
  }

  // If trialEndDate is after dueDate, flag trialEndDate as uncertain
  if (trialEndDate && dueDate && trialEndDate > dueDate) {
    fieldsMeta.trialEndDate = {
      ...fieldsMeta.trialEndDate,
      uncertain: true,
      uncertaintyReason: "trial_after_due_date",
    };
  }

  // referenceNumber
  let referenceNumber: string | null = null;
  {
    const s = shells.referenceNumber;
    if (s.value !== null) {
      if (typeof s.value === "string" && s.value.trim() && !s.value.includes("\0")) {
        referenceNumber = s.value.trim().slice(0, 120);
        fieldsMeta.referenceNumber = makeFieldMeta(true, s.confidence, s.evidence, s.page);
      } else {
        fieldsMeta.referenceNumber = makeFieldMeta(
          false,
          s.confidence,
          s.evidence,
          s.page,
          "invalid_reference",
        );
      }
    } else {
      fieldsMeta.referenceNumber = makeFieldMeta(false, 0, null, null);
    }
  }

  // documentType
  let documentType: DocumentType | null = null;
  {
    const s = shells.documentType;
    if (s.value !== null) {
      if (isDocumentType(s.value)) {
        documentType = s.value;
        fieldsMeta.documentType = makeFieldMeta(true, s.confidence, s.evidence, s.page);
      } else {
        fieldsMeta.documentType = makeFieldMeta(
          false,
          s.confidence,
          s.evidence,
          s.page,
          "invalid_document_type",
        );
      }
    } else {
      fieldsMeta.documentType = makeFieldMeta(false, 0, null, null);
    }
  }

  return {
    ok: true,
    data: {
      name,
      amountInMinorUnits,
      currency,
      cycle,
      cycleInterval,
      dueDate,
      paidDate,
      trialEndDate,
      referenceNumber,
      documentType,
      fieldsMeta,
    },
  };
}

export function suggestCategoryFromDocumentType(
  documentType: DocumentType | null,
): BillCategory {
  switch (documentType) {
    case "vehicle_tax":
      return "vehicle";
    case "insurance_policy":
      return "insurance_health";
    case "receipt":
      return "subscription";
    default:
      return "other";
  }
}

// ============================================================================
// C-31: Existing Bill Matching & Edited-Field Tracking
// ============================================================================

export interface CandidateMatchInput {
  name: string | null;
  currency: "THB" | "USD" | null;
  cycle: BillingCycle | null;
  amountInMinorUnits: number | null;
}

export interface SuggestedBillMatch {
  subscriptionId: string;
  name: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  cycle: BillingCycle;
  nextBillingDate: string | null;
  version: number;
  score: number;
  reasons: string[];
}

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenOverlapScore(a: string, b: string): number {
  const normA = normalizeForMatch(a);
  const normB = normalizeForMatch(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  if (normA.includes(normB) || normB.includes(normA)) return 0.85;
  const tokensA = new Set(normA.split(" ").filter((t) => t.length >= 2));
  const tokensB = new Set(normB.split(" ").filter((t) => t.length >= 2));
  if (!tokensA.size || !tokensB.size) return 0;
  let shared = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) shared += 1;
  }
  return shared / Math.max(tokensA.size, tokensB.size);
}

export function findMatchingBills(
  candidate: CandidateMatchInput,
  bills: readonly (Pick<
    Bill,
    "id" | "name" | "amountInMinorUnits" | "currency" | "cycle" | "nextBillingDate"
  > & { version?: number })[],
): SuggestedBillMatch[] {
  if (!candidate.name && !candidate.amountInMinorUnits) return [];

  const matches: SuggestedBillMatch[] = [];
  for (const bill of bills) {
    let score = 0;
    const reasons: string[] = [];

    if (candidate.name) {
      const nameSim = tokenOverlapScore(candidate.name, bill.name);
      if (nameSim >= 0.85) {
        score += 60;
        reasons.push("Matching name");
      } else if (nameSim >= 0.45) {
        score += Math.round(nameSim * 50);
        reasons.push("Similar name");
      }
    }

    if (candidate.currency && candidate.currency === bill.currency) {
      score += 15;
      reasons.push("Same currency");
    }

    if (candidate.cycle && candidate.cycle === bill.cycle) {
      score += 15;
      reasons.push("Same billing cycle");
    }

    if (
      candidate.amountInMinorUnits !== null &&
      candidate.currency === bill.currency
    ) {
      const diff = Math.abs(candidate.amountInMinorUnits - bill.amountInMinorUnits);
      const tolerance = Math.max(100, Math.round(bill.amountInMinorUnits * 0.1));
      if (diff === 0) {
        score += 15;
        reasons.push("Exact amount");
      } else if (diff <= tolerance) {
        score += 8;
        reasons.push("Similar amount");
      }
    }

    // Require meaningful name match or exact amount+currency+cycle match
    const hasNameReason = reasons.some((r) => r.includes("name"));
    if (score >= 45 && (hasNameReason || score >= 45)) {
      matches.push({
        subscriptionId: bill.id,
        name: bill.name,
        amountInMinorUnits: bill.amountInMinorUnits,
        currency: bill.currency,
        cycle: bill.cycle,
        nextBillingDate: bill.nextBillingDate || null,
        version: bill.version ?? 1,
        score,
        reasons,
      });
    }
  }

  return matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, 5);
}

/**
 * Compares extracted candidate values against what the user confirmed
 * to record which fields required user correction (used for C-32 live fix rate).
 */
export function computeEditedFields(
  extracted: {
    name: string | null;
    amountInMinorUnits: number | null;
    currency: "THB" | "USD" | null;
    cycle: BillingCycle | null;
    dueDate: string | null;
    paidDate: string | null;
    trialEndDate: string | null;
  },
  confirmed: {
    name: string;
    amountInMinorUnits: number;
    currency: "THB" | "USD";
    cycle: BillingCycle;
    nextBillingDate: string | null;
    paidOn?: string | null;
    trialEndDate: string | null;
  },
): { editedFields: string[]; totalFieldsReviewed: number } {
  const edited: string[] = [];
  const totalFieldsReviewed = 6; // name, amountInMinorUnits, currency, cycle, dueDate, trialEndDate (+ paidDate if present)

  if ((extracted.name ?? "").trim().toLowerCase() !== confirmed.name.trim().toLowerCase()) {
    edited.push("name");
  }
  if (extracted.amountInMinorUnits !== confirmed.amountInMinorUnits) {
    edited.push("amountInMinorUnits");
  }
  if (extracted.currency !== confirmed.currency) {
    edited.push("currency");
  }
  if (extracted.cycle !== confirmed.cycle) {
    edited.push("cycle");
  }
  if ((extracted.dueDate ?? null) !== (confirmed.nextBillingDate || null)) {
    edited.push("dueDate");
  }
  if ((extracted.trialEndDate ?? null) !== (confirmed.trialEndDate || null)) {
    edited.push("trialEndDate");
  }

  let total = totalFieldsReviewed;
  if (extracted.paidDate || confirmed.paidOn) {
    total += 1;
    if ((extracted.paidDate ?? null) !== (confirmed.paidOn || null)) {
      edited.push("paidDate");
    }
  }

  return { editedFields: edited, totalFieldsReviewed: total };
}

/**
 * Converts Thai Buddhist Era (พ.ศ.) year >= 2400 to Gregorian year (ค.ศ.).
 */
export function convertThaiYearToGregorian(year: number): number {
  return year >= 2400 ? year - 543 : year;
}
