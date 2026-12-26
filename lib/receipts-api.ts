import type { BillCategory, BillingCycle } from "./bills";
import { isLocale, pickCatalog, type Locale } from "./i18n";
import { receiptsCatalog } from "./i18n/messages/receipts";
import type {
  DocumentType,
  ExtractionFieldKey,
  SuggestedBillMatch,
  ValidatedFieldMeta,
} from "./receipt-ocr";
import { api, ApiError, type ApiSubscriptionRow } from "./tracker-api";

export interface ReceiptAddressInfo {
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

export interface ReceiptDocumentItem {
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
  candidateState: "pending" | "approved" | "linked" | "dismissed" | null;
  duplicateOfDocumentId?: string | null;
  createdAt: string;
}

export function canReviewReceipt(doc: ReceiptDocumentItem): boolean {
  return doc.ocrStatus === "ready" && Boolean(doc.candidateId) && doc.candidateState === "pending";
}

export interface ReceiptMetrics {
  decisionsCount: number;
  confirmedCount: number;
  skippedCount: number;
  totalFieldsReviewed: number;
  editedFieldsCount: number;
  fixRate: number | null;
  byField: Record<string, number>;
}

export function documentContentUrl(documentId: string): string {
  return `/api/v1/documents/${encodeURIComponent(documentId)}/content`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function mimeShortLabel(mime: string): string {
  if (mime === "application/pdf") return "PDF";
  if (mime === "image/png") return "PNG";
  if (mime === "image/jpeg") return "JPEG";
  return "FILE";
}

export async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)));
  }
  return btoa(binary);
}

async function apiWithMessage(
  path: string,
  method = "GET",
  body?: object,
): Promise<Response> {
  const response = await fetch("/api/v1" + path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      ...(body && { "Content-Type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) {
    let code: string | undefined;
    let message: string | undefined;
    try {
      const payload = (await response.json()) as {
        error?: unknown;
        message?: unknown;
      };
      if (typeof payload.error === "string") code = payload.error;
      if (typeof payload.message === "string") message = payload.message;
    } catch {
      // ignore non-JSON errors
    }
    const err = new ApiError(response.status, code);
    if (message) err.message = message;
    throw err;
  }
  return response;
}

export async function fetchReceiptAddress(): Promise<ReceiptAddressInfo> {
  const res = await apiWithMessage("/receipt-address");
  return (await res.json()) as ReceiptAddressInfo;
}

export async function rotateReceiptAddress(): Promise<ReceiptAddressInfo> {
  const res = await apiWithMessage("/receipt-address/rotate", "POST");
  return (await res.json()) as ReceiptAddressInfo;
}

export async function disableReceiptAddress(): Promise<ReceiptAddressInfo> {
  const res = await apiWithMessage("/receipt-address/disable", "POST");
  return (await res.json()) as ReceiptAddressInfo;
}

export async function enableReceiptAddress(): Promise<ReceiptAddressInfo> {
  const res = await apiWithMessage("/receipt-address/enable", "POST");
  return (await res.json()) as ReceiptAddressInfo;
}

type OcrConsent = Pick<ReceiptAddressInfo, "ocrConsentAccepted" | "ocrConsentVersion">;

export async function fetchOcrConsent(): Promise<OcrConsent> {
  const res = await apiWithMessage("/receipt-ocr/consent");
  return (await res.json()) as OcrConsent;
}

export async function setOcrConsent(accepted: boolean): Promise<OcrConsent> {
  const res = await apiWithMessage("/receipt-ocr/consent", "POST", { accepted });
  return (await res.json()) as OcrConsent;
}

export function receiptActionError(error: unknown, fallback: string, locale?: Locale): string {
  const activeLocale: Locale =
    locale ??
    (typeof document !== "undefined" && isLocale(document.documentElement?.lang)
      ? document.documentElement.lang
      : "en");
  if (error instanceof ApiError) {
    const mapped = pickCatalog(receiptsCatalog, activeLocale).apiErrors as Record<string, string>;
    if (error.code && error.code in mapped) return mapped[error.code];
    if (activeLocale === "th") return fallback;
    if (!error.message.startsWith("HTTP ")) return error.message;
  }
  return fallback;
}

export async function listDocuments(options: {
  subscriptionId?: string;
  source?: "upload" | "email";
} = {}): Promise<ReceiptDocumentItem[]> {
  const params = new URLSearchParams();
  if (options.subscriptionId) params.set("subscriptionId", options.subscriptionId);
  if (options.source) params.set("source", options.source);
  const qs = params.toString();
  const res = await api(qs ? `/documents?${qs}` : "/documents");
  const data = await res.json();
  return Array.isArray(data) ? (data as ReceiptDocumentItem[]) : [];
}

export async function uploadDocumentFile(
  file: File,
  options: { subscriptionId?: string; runOcr?: boolean } = {},
): Promise<ReceiptDocumentItem> {
  const contentBase64 = await fileToBase64(file);
  const res = await apiWithMessage("/documents", "POST", {
    filename: file.name,
    contentBase64,
    ...(options.subscriptionId ? { subscriptionId: options.subscriptionId } : {}),
    ...(options.runOcr !== undefined ? { runOcr: options.runOcr } : {}),
  });
  return (await res.json()) as ReceiptDocumentItem;
}

export async function getDocument(documentId: string): Promise<ReceiptDocumentItem> {
  const res = await apiWithMessage(`/documents/${encodeURIComponent(documentId)}`);
  return (await res.json()) as ReceiptDocumentItem;
}

export async function triggerDocumentExtract(
  documentId: string,
): Promise<ReceiptDocumentItem> {
  const res = await apiWithMessage(
    `/documents/${encodeURIComponent(documentId)}/extract`,
    "POST",
  );
  return (await res.json()) as ReceiptDocumentItem;
}

export async function deleteDocument(documentId: string): Promise<void> {
  await apiWithMessage(`/documents/${encodeURIComponent(documentId)}`, "DELETE");
}

export async function fetchReceiptMetrics(): Promise<ReceiptMetrics> {
  const res = await api("/receipts/metrics");
  return (await res.json()) as ReceiptMetrics;
}
