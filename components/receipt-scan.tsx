"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  ArrowsClockwiseIcon,
  CameraIcon,
  EyeIcon,
  FilePdfIcon,
  ImageIcon,
  ScanIcon,
  ShieldCheckIcon,
  TrashIcon,
  UploadSimpleIcon,
} from "@phosphor-icons/react";
import { MAX_DOCUMENT_BYTES } from "../lib/receipt-ocr";
import {
  canReviewReceipt,
  deleteDocument,
  documentContentUrl,
  fetchOcrConsent,
  formatFileSize,
  getDocument,
  listDocuments,
  mimeShortLabel,
  receiptActionError,
  setOcrConsent,
  triggerDocumentExtract,
  uploadDocumentFile,
  type ReceiptDocumentItem,
} from "../lib/receipts-api";
import { announceReviewChange } from "../lib/review-api";
import { getVerifiedAccount, setCachedReceiptState } from "../lib/session-cache";
import { ApiError } from "../lib/tracker-api";
import { ActionLabel, InlineRetryCard, SectionRowsSkeleton, useDelayedVisible } from "./loading-ui";

export const RECEIPT_ACCEPT = "image/jpeg,image/png,application/pdf,.jpg,.jpeg,.png,.pdf";

export function receiptStatusBadge(doc: ReceiptDocumentItem, isScanningLocally: boolean): {
  label: string;
  className: string;
  isReading?: boolean;
} {
  if (isScanningLocally) {
    return { label: "Reading", className: "pulse-badge pulse-badge-trial", isReading: true };
  }
  if (doc.candidateState === "approved") return { label: "Saved", className: "pulse-badge pulse-badge-paid" };
  if (doc.candidateState === "linked") return { label: "Linked", className: "pulse-badge pulse-badge-paid" };
  if (doc.candidateState === "dismissed") return { label: "Dismissed", className: "pulse-badge pulse-badge-soft" };
  if (doc.ocrStatus === "queued" || doc.ocrStatus === "reading") {
    return { label: "Reading", className: "pulse-badge pulse-badge-trial", isReading: true };
  }
  if (doc.ocrStatus === "ready") return { label: "Ready to review", className: "pulse-badge pulse-badge-lime" };
  if (doc.ocrStatus === "failed") return { label: "Failed", className: "pulse-badge pulse-badge-overdue" };
  return { label: "Attachment only", className: "pulse-badge pulse-badge-soft" };
}

/**
 * Uploads outlive the scan step: closing the overlay does not cancel a request the server
 * is already handling, and reopening the step shows it still running.
 */
const activeUploads = new Map<string, string>();
const uploadListeners = new Set<() => void>();
let uploadSnapshot: readonly string[] = [];

function emitUploads() {
  uploadSnapshot = [...activeUploads.values()];
  for (const listener of uploadListeners) listener();
}

function subscribeUploads(listener: () => void) {
  uploadListeners.add(listener);
  return () => uploadListeners.delete(listener);
}

export function useActiveReceiptUploads(): readonly string[] {
  return useSyncExternalStore(subscribeUploads, () => uploadSnapshot, () => uploadSnapshot);
}

export function hasActiveReceiptUpload(): boolean {
  return activeUploads.size > 0;
}

type Consent = "loading" | "accepted" | "required" | "declined" | "unavailable";

function cacheDocs(documents: ReceiptDocumentItem[]) {
  const account = getVerifiedAccount();
  if (account) setCachedReceiptState(account.id, { documents, hasDocuments: true });
}

/**
 * The scan step of the Add a bill overlay: consent when needed, camera capture or file upload,
 * reading, then the review card. Earlier receipts, running scans and retries stay below.
 */
export function ScanReceiptStep({
  onReview,
  onManual,
}: {
  /** Opens the review card for a finished scan. */
  onReview: (candidateId: string) => void;
  /** Leaves scanning for the manual form. */
  onManual: () => void;
}) {
  const [consent, setConsent] = useState<Consent>("loading");
  const [consentBusy, setConsentBusy] = useState(false);
  const [documents, setDocuments] = useState<ReceiptDocumentItem[]>([]);
  const [docsLoading, setDocsLoading] = useState(true);
  const [docsError, setDocsError] = useState("");
  const [busyDocs, setBusyDocs] = useState<Record<string, "scanning" | "deleting">>({});
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [failedDocId, setFailedDocId] = useState<string | null>(null);
  const [canCapture, setCanCapture] = useState(false);
  const uploads = useActiveReceiptUploads();
  const uploading = uploads.length > 0;
  const mountedRef = useRef(true);
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const showDocsSkeleton = useDelayedVisible(docsLoading, 250);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    // Offer the camera only where the browser hands file inputs to it (phones and tablets).
    try {
      setCanCapture(window.matchMedia("(pointer: coarse)").matches);
    } catch {
      setCanCapture(false);
    }
  }, []);

  const loadConsent = useCallback(async () => {
    setConsent("loading");
    try {
      const result = await fetchOcrConsent();
      if (mountedRef.current) setConsent(result.ocrConsentAccepted === true ? "accepted" : "required");
    } catch {
      if (mountedRef.current) setConsent("unavailable");
    }
  }, []);

  const loadDocs = useCallback(async () => {
    setDocsLoading(true);
    try {
      const docs = await listDocuments();
      if (!mountedRef.current) return;
      setDocuments(docs);
      setDocsError("");
      cacheDocs(docs);
    } catch {
      if (mountedRef.current) setDocsError("Couldn’t load your earlier receipts.");
    } finally {
      if (mountedRef.current) setDocsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConsent();
    void loadDocs();
  }, [loadConsent, loadDocs]);

  // Refresh the list when an upload that started before the step reopened finishes.
  const previousUploads = useRef(uploads.length);
  useEffect(() => {
    if (previousUploads.current > uploads.length) void loadDocs();
    previousUploads.current = uploads.length;
  }, [uploads.length, loadDocs]);

  const replaceDoc = useCallback((doc: ReceiptDocumentItem) => {
    setDocuments((prev) => {
      const exists = prev.some((d) => d.id === doc.id);
      const next = exists ? prev.map((d) => (d.id === doc.id ? doc : d)) : [doc, ...prev];
      cacheDocs(next);
      return next;
    });
  }, []);

  /** Follows a scan the server accepted. Closing stops following; the server still finishes. */
  const followScan = useCallback(
    async (documentId: string): Promise<ReceiptDocumentItem | null> => {
      for (let attempt = 0; attempt < 60 && mountedRef.current; attempt++) {
        let doc: ReceiptDocumentItem;
        try {
          doc = await getDocument(documentId);
        } catch {
          return null;
        }
        if (!mountedRef.current) return null;
        replaceDoc(doc);
        if (doc.ocrStatus === "ready" || doc.ocrStatus === "failed" || doc.ocrStatus === "none") {
          announceReviewChange();
          return doc;
        }
        await new Promise((resolve) => setTimeout(resolve, attempt < 5 ? 600 : 2000));
      }
      return null;
    },
    [replaceDoc],
  );

  const afterScan = useCallback(
    (doc: ReceiptDocumentItem | null) => {
      if (!mountedRef.current) return;
      if (!doc) {
        setNotice("Still reading. You can close this; the result will wait in Pending Review.");
        return;
      }
      if (doc.ocrStatus === "ready" && doc.candidateId && doc.candidateState === "pending") {
        onReview(doc.candidateId);
      } else if (doc.ocrStatus === "ready" && doc.candidateId) {
        setNotice("This receipt matches one you already reviewed, so nothing new was added.");
      } else if (doc.ocrStatus === "none") {
        setNotice(`Uploaded ${doc.originalFilename}. AI reading didn’t run, so nothing was added.`);
      } else if (doc.ocrStatus === "failed") {
        setFailedDocId(doc.id);
        setError(doc.ocrErrorMessage || "Could not read bill details from this file.");
      }
    },
    [onReview],
  );

  async function allowScanning() {
    if (consentBusy) return;
    setConsentBusy(true);
    setError("");
    try {
      const updated = await setOcrConsent(true);
      setConsent(updated.ocrConsentAccepted ? "accepted" : "required");
    } catch (err) {
      setError(receiptActionError(err, "Couldn’t turn on AI reading. Try again."));
    } finally {
      setConsentBusy(false);
    }
  }

  async function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    // One upload at a time, so a double tap never sends the same receipt twice.
    if (!file || hasActiveReceiptUpload()) return;
    setError("");
    setNotice("");
    setFailedDocId(null);
    if (file.size === 0) {
      setError("File is empty.");
      return;
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      setError("File exceeds the 10 MB size limit.");
      return;
    }
    const key = `${Date.now()}:${file.name}`;
    activeUploads.set(key, file.name);
    emitUploads();
    let doc: ReceiptDocumentItem;
    try {
      doc = await uploadDocumentFile(file, { runOcr: true });
    } catch (err) {
      activeUploads.delete(key);
      emitUploads();
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.code === "ocr_consent_required") {
        setConsent("required");
        setError("Turn on AI reading to scan receipts.");
      } else {
        setError(receiptActionError(err, "Couldn’t upload this receipt. Try again."));
      }
      return;
    }
    activeUploads.delete(key);
    emitUploads();
    announceReviewChange();
    if (!mountedRef.current) return;
    replaceDoc(doc);
    if (doc.ocrStatus === "queued" || doc.ocrStatus === "reading") {
      setNotice(`Reading ${doc.originalFilename}…`);
      const settled = await followScan(doc.id);
      if (mountedRef.current) setNotice("");
      afterScan(settled);
    } else {
      afterScan(doc);
    }
  }

  async function retry(doc: ReceiptDocumentItem) {
    if (busyDocs[doc.id] || consent !== "accepted") return;
    setBusyDocs((prev) => ({ ...prev, [doc.id]: "scanning" }));
    setError("");
    setNotice("");
    setFailedDocId(null);
    replaceDoc({ ...doc, ocrStatus: "reading", ocrErrorMessage: null });
    try {
      const updated = await triggerDocumentExtract(doc.id);
      replaceDoc(updated);
      afterScan(
        updated.ocrStatus === "queued" || updated.ocrStatus === "reading" ? await followScan(updated.id) : updated,
      );
    } catch (err) {
      const message = receiptActionError(err, "Couldn’t read this document.");
      replaceDoc({ ...doc, ocrStatus: "failed", ocrErrorMessage: message });
      if (mountedRef.current) {
        setFailedDocId(doc.id);
        setError(receiptActionError(err, "Couldn’t scan this document. Try again."));
      }
    } finally {
      if (mountedRef.current) {
        setBusyDocs((prev) => {
          const next = { ...prev };
          delete next[doc.id];
          return next;
        });
      }
    }
  }

  async function remove(doc: ReceiptDocumentItem) {
    if (busyDocs[doc.id]) return;
    setBusyDocs((prev) => ({ ...prev, [doc.id]: "deleting" }));
    setError("");
    try {
      await deleteDocument(doc.id);
      setDocuments((prev) => {
        const next = prev.filter((item) => item.id !== doc.id);
        cacheDocs(next);
        return next;
      });
      setNotice(`Deleted ${doc.originalFilename}.`);
      announceReviewChange();
    } catch (err) {
      setError(receiptActionError(err, "Couldn’t delete this document."));
    } finally {
      if (mountedRef.current) {
        setBusyDocs((prev) => {
          const next = { ...prev };
          delete next[doc.id];
          return next;
        });
      }
    }
  }

  const failedDoc = failedDocId ? documents.find((d) => d.id === failedDocId) : undefined;

  return (
    <div className="pulse-scan-step">
      {notice && (
        <p role="status" className="pulse-banner pulse-banner-notice">
          {notice}
        </p>
      )}
      {error && (
        <div role="alert" className="pulse-banner pulse-banner-alert pulse-scan-error">
          <p>{error}</p>
          <div className="pulse-scan-error-actions">
            {failedDoc && consent === "accepted" && (
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => void retry(failedDoc)}>
                <ArrowsClockwiseIcon size={14} aria-hidden="true" /> Retry
              </button>
            )}
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onManual}>
              Enter manually
            </button>
          </div>
        </div>
      )}

      {consent === "loading" ? (
        <p role="status" className="pulse-section-sub">Checking receipt scanning…</p>
      ) : consent === "unavailable" ? (
        <div className="pulse-scan-panel">
          <p className="pulse-scan-panel-title">Scanning is unavailable right now</p>
          <p className="pulse-section-sub">You can try again, or enter the bill yourself.</p>
          <div className="pulse-scan-actions">
            <button type="button" className="pulse-btn pulse-btn-dark" onClick={() => void loadConsent()}>
              <ArrowsClockwiseIcon size={16} aria-hidden="true" /> Try again
            </button>
            <button type="button" className="pulse-btn pulse-btn-surface" onClick={onManual}>
              Enter manually
            </button>
          </div>
        </div>
      ) : consent === "required" || consent === "declined" ? (
        <div className="pulse-scan-panel" aria-labelledby="scan-consent-title">
          <span className="pulse-scan-panel-icon" aria-hidden="true">
            <ShieldCheckIcon size={22} weight="bold" />
          </span>
          <p className="pulse-scan-panel-title" id="scan-consent-title">
            {consent === "declined" ? "No problem" : "Allow AI to read your receipts?"}
          </p>
          {consent === "declined" ? (
            <p className="pulse-section-sub">
              Without AI reading, you can enter the bill yourself. You can turn reading on later in Account.
            </p>
          ) : (
            <p className="pulse-section-sub">
              WhatSubb sends only the receipts you choose to an external vision AI, which pre-fills the bill for your
              review. Nothing is saved until you confirm it. You can turn this off in{" "}
              <Link href="/app/account/#receipt-consent">Account</Link>.
            </p>
          )}
          <div className="pulse-scan-actions">
            {consent === "declined" ? (
              <>
                <button type="button" className="pulse-btn pulse-btn-dark" onClick={onManual}>
                  Enter manually
                </button>
                <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setConsent("required")}>
                  Back
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="pulse-btn pulse-btn-dark"
                  disabled={consentBusy}
                  onClick={() => void allowScanning()}
                >
                  <ActionLabel idle="Allow AI reading" busy="Turning on…" isBusy={consentBusy} />
                </button>
                <button
                  type="button"
                  className="pulse-btn pulse-btn-surface"
                  disabled={consentBusy}
                  onClick={() => setConsent("declined")}
                >
                  Not now
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="pulse-scan-panel">
          <p className="pulse-section-sub">
            Use a JPEG, PNG or PDF up to 10 MB. You check every field before anything is saved.
          </p>
          <div className="pulse-scan-actions">
            {canCapture && (
              <button
                type="button"
                className="pulse-btn pulse-btn-dark"
                disabled={uploading}
                onClick={() => cameraRef.current?.click()}
              >
                <CameraIcon size={18} weight="bold" aria-hidden="true" /> Take a photo
              </button>
            )}
            <button
              type="button"
              className={canCapture ? "pulse-btn pulse-btn-surface" : "pulse-btn pulse-btn-dark"}
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
            >
              <UploadSimpleIcon size={18} weight="bold" aria-hidden="true" />
              <ActionLabel idle="Upload a file" busy="Uploading…" isBusy={uploading} />
            </button>
          </div>
          {uploading && (
            <p role="status" className="pulse-section-sub">
              <span className="pulse-updating-dot" aria-hidden="true" /> Uploading {uploads[0]}… You can close this; the
              result will wait in Pending Review.
            </p>
          )}
          {canCapture && (
            <input
              ref={cameraRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="pulse-sr-file"
              tabIndex={-1}
              aria-label="Take a photo of a receipt"
              onChange={(e) => void handleFile(e)}
            />
          )}
          <input
            ref={fileRef}
            type="file"
            accept={RECEIPT_ACCEPT}
            className="pulse-sr-file"
            tabIndex={-1}
            aria-label="Upload receipt for OCR"
            onChange={(e) => void handleFile(e)}
          />
        </div>
      )}

      <section className="pulse-scan-history" aria-labelledby="scan-history-title">
        <h3 id="scan-history-title" className="pulse-eyebrow-label">
          {docsLoading ? "Earlier receipts" : `Earlier receipts (${documents.length})`}
        </h3>
        <div aria-busy={docsLoading}>
          {docsError ? (
            <InlineRetryCard message={docsError} retrying={docsLoading} onRetry={() => void loadDocs()} />
          ) : docsLoading ? (
            showDocsSkeleton ? <SectionRowsSkeleton rows={2} testId="receipt-inbox-skeleton" /> : null
          ) : documents.length === 0 ? (
            <p className="pulse-section-sub">No receipts yet. Receipts you forward by email appear here too.</p>
          ) : (
            <ul className="pulse-inbox-list" aria-label="Receipt inbox">
              {documents.map((doc) => {
                const rowBusy = busyDocs[doc.id];
                const isScanning = rowBusy === "scanning";
                const badge = receiptStatusBadge(doc, isScanning);
                const canReview = !isScanning && canReviewReceipt(doc);
                const isFailed = !isScanning && doc.ocrStatus === "failed";
                return (
                  <li key={doc.id} className="pulse-inbox-row" data-status={isScanning ? "reading" : doc.ocrStatus}>
                    <div className="pulse-attach-info">
                      <span className="pulse-attach-icon" aria-hidden="true">
                        {doc.mimeType === "application/pdf" ? (
                          <FilePdfIcon size={18} weight="bold" />
                        ) : (
                          <ImageIcon size={18} weight="bold" />
                        )}
                      </span>
                      <div className="pulse-attach-meta">
                        <div className="pulse-inbox-title-row">
                          <strong>{doc.originalFilename}</strong>
                          <span className={badge.className}>
                            {badge.isReading && <span className="pulse-updating-dot" aria-hidden="true" />}
                            {badge.label}
                          </span>
                        </div>
                        <small>
                          {doc.source === "email" ? "Forwarded email" : "Uploaded"} · {mimeShortLabel(doc.mimeType)} ·{" "}
                          {formatFileSize(doc.sizeBytes)}
                          {doc.subscriptionName ? ` · Linked to ${doc.subscriptionName}` : ""}
                        </small>
                        {isFailed && doc.ocrErrorMessage && <small className="pulse-inbox-err">{doc.ocrErrorMessage}</small>}
                      </div>
                    </div>
                    <div className="pulse-attach-actions">
                      {canReview && doc.candidateId && (
                        <button
                          type="button"
                          className="pulse-btn pulse-btn-sm pulse-btn-accent"
                          disabled={Boolean(rowBusy)}
                          onClick={() => onReview(doc.candidateId!)}
                        >
                          <EyeIcon size={14} weight="bold" aria-hidden="true" /> Review &amp; save
                        </button>
                      )}
                      {isFailed && !doc.candidateId && (
                        <button
                          type="button"
                          className="pulse-btn pulse-btn-sm pulse-btn-surface"
                          disabled={Boolean(rowBusy) || consent !== "accepted"}
                          aria-label={`Retry ${doc.originalFilename}`}
                          onClick={() => void retry(doc)}
                        >
                          <ArrowsClockwiseIcon size={14} aria-hidden="true" />
                          <ActionLabel idle="Retry" busy="Retrying…" isBusy={isScanning} />
                        </button>
                      )}
                      {isFailed && !doc.candidateId && (
                        <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onManual}>
                          Enter manually
                        </button>
                      )}
                      {doc.ocrStatus === "none" && !doc.candidateId && (
                        <button
                          type="button"
                          className="pulse-btn pulse-btn-sm pulse-btn-surface"
                          disabled={Boolean(rowBusy) || consent !== "accepted"}
                          onClick={() => void retry(doc)}
                        >
                          <ScanIcon size={14} aria-hidden="true" />
                          <ActionLabel idle="Scan" busy="Scanning…" isBusy={isScanning} />
                        </button>
                      )}
                      <a
                        href={documentContentUrl(doc.id)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="pulse-btn pulse-btn-sm pulse-btn-surface"
                      >
                        View
                      </a>
                      <button
                        type="button"
                        className="pulse-btn pulse-btn-sm pulse-btn-danger-outline"
                        aria-label={`Delete ${doc.originalFilename}`}
                        disabled={Boolean(rowBusy)}
                        onClick={() => void remove(doc)}
                      >
                        <TrashIcon size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
