"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowsClockwiseIcon,
  CheckIcon,
  CopyIcon,
  EnvelopeSimpleIcon,
  EyeIcon,
  FilePdfIcon,
  ImageIcon,
  PowerIcon,
  ScanIcon,
  TrashIcon,
  UploadSimpleIcon,
} from "@phosphor-icons/react";
import { MAX_DOCUMENT_BYTES } from "../lib/receipt-ocr";
import {
  canReviewReceipt,
  deleteDocument,
  getDocument,
  disableReceiptAddress,
  documentContentUrl,
  enableReceiptAddress,
  fetchOcrConsent,
  fetchReceiptAddress,
  fetchReceiptMetrics,
  formatFileSize,
  listDocuments,
  mimeShortLabel,
  receiptActionError,
  rotateReceiptAddress,
  setOcrConsent,
  triggerDocumentExtract,
  uploadDocumentFile,
  type ReceiptAddressInfo,
  type ReceiptDocumentItem,
  type ReceiptMetrics,
} from "../lib/receipts-api";
import {
  getCachedReceiptState,
  setCachedReceiptState,
} from "../lib/session-cache";
import { ApiError, type ApiSubscriptionRow, type TrackerBill } from "../lib/tracker-api";
import {
  ActionLabel,
  InlineRetryCard,
  SectionRowsSkeleton,
  useDelayedVisible,
  useSlowWait,
} from "./loading-ui";
import { announceReviewChange } from "../lib/review-api";
import { CandidateReviewDialog } from "./review-center";

function statusBadge(doc: ReceiptDocumentItem, isScanningLocally: boolean): {
  label: string;
  className: string;
  isReading?: boolean;
} {
  if (isScanningLocally) {
    return { label: "Reading", className: "pulse-badge pulse-badge-trial", isReading: true };
  }
  if (doc.candidateState === "approved") {
    return { label: "Saved", className: "pulse-badge pulse-badge-paid" };
  }
  if (doc.candidateState === "linked") {
    return { label: "Linked", className: "pulse-badge pulse-badge-paid" };
  }
  if (doc.candidateState === "dismissed") {
    return { label: "Dismissed", className: "pulse-badge pulse-badge-soft" };
  }
  if (doc.ocrStatus === "queued" || doc.ocrStatus === "reading") {
    return { label: "Reading", className: "pulse-badge pulse-badge-trial", isReading: true };
  }
  if (doc.ocrStatus === "ready") {
    return { label: "Ready to review", className: "pulse-badge pulse-badge-lime" };
  }
  if (doc.ocrStatus === "failed") {
    return { label: "Failed", className: "pulse-badge pulse-badge-overdue" };
  }
  return { label: "Attachment only", className: "pulse-badge pulse-badge-soft" };
}

export function ReceiptForwardingSection({
  accountId,
  bills,
  onBillChanged,
}: {
  accountId: string;
  bills: readonly TrackerBill[];
  onBillChanged: (row: ApiSubscriptionRow | null) => void;
}) {
  const initialReceipt = getCachedReceiptState(accountId);
  const [addressInfo, setAddressInfo] = useState<ReceiptAddressInfo | null>(
    () => initialReceipt?.addressInfo ?? null,
  );
  const [documents, setDocuments] = useState<ReceiptDocumentItem[]>(
    () => initialReceipt?.documents ?? [],
  );
  const [metrics, setMetrics] = useState<ReceiptMetrics | null>(
    () => initialReceipt?.metrics ?? null,
  );
  const [addressLoading, setAddressLoading] = useState(
    () => !(initialReceipt?.hasAddress),
  );
  const [docsLoading, setDocsLoading] = useState(
    () => !(initialReceipt?.hasDocuments),
  );
  const [addressError, setAddressError] = useState("");
  const [inboxError, setInboxError] = useState("");
  const [ocrConsentAccepted, setOcrConsentAccepted] = useState(
    () => initialReceipt?.addressInfo?.ocrConsentAccepted ?? false,
  );
  const [addressBusy, setAddressBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busyDocs, setBusyDocs] = useState<Record<string, "scanning" | "reviewing" | "deleting">>({});
  const [transitionedIds, setTransitionedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [reviewCandidate, setReviewCandidate] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /**
   * Follows a scan the server accepted. If the user leaves, polling stops but the server
   * finishes the scan, and the result waits in Pending Review.
   */
  const followScan = useCallback(async (documentId: string): Promise<ReceiptDocumentItem | null> => {
    for (let attempt = 0; attempt < 60 && mountedRef.current; attempt++) {
      let doc: ReceiptDocumentItem;
      try {
        doc = await getDocument(documentId);
      } catch {
        return null;
      }
      if (!mountedRef.current) return null;
      setDocuments((prev) => {
        const next = prev.map((d) => (d.id === doc.id ? doc : d));
        setCachedReceiptState(accountId, { documents: next, hasDocuments: true });
        return next;
      });
      if (doc.ocrStatus === "ready" || doc.ocrStatus === "failed" || doc.ocrStatus === "none") {
        announceReviewChange();
        return doc;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt < 5 ? 600 : 2000));
    }
    return null;
  }, [accountId]);

  function afterScan(doc: ReceiptDocumentItem | null) {
    if (!doc) {
      setNotice("Still reading. You can leave this page; the result will wait in Pending Review.");
      return;
    }
    if (doc.ocrStatus === "ready" && doc.candidateId && doc.candidateState === "pending") {
      setReviewCandidate(doc.candidateId);
    } else if (doc.ocrStatus === "ready" && doc.candidateId) {
      setNotice("This receipt matches one you already reviewed, so nothing new was added.");
    } else if (doc.ocrStatus === "failed") {
      setError(
        (doc.ocrErrorMessage || "Could not read bill details from this file.") +
          " Use Retry, or enter the bill manually.",
      );
    }
  }
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const docsLoadInFlightRef = useRef(false);
  const prevStatusRef = useRef<Map<string, ReceiptDocumentItem["ocrStatus"]>>(
    new Map((initialReceipt?.documents ?? []).map((doc) => [doc.id, doc.ocrStatus])),
  );

  const showAddressSkeleton = useDelayedVisible(addressLoading, 250);
  const showDocsSkeleton = useDelayedVisible(docsLoading, 250);
  const slowDocsWait = useSlowWait(docsLoading, 5000);

  const loadAddress = useCallback(async () => {
    const cached = getCachedReceiptState(accountId);
    if (!cached?.hasAddress) setAddressLoading(true);
    try {
      const addr = await fetchReceiptAddress();
      setAddressInfo(addr);
      setOcrConsentAccepted(addr.ocrConsentAccepted);
      setAddressError("");
      setCachedReceiptState(accountId, { addressInfo: addr, hasAddress: true });
    } catch (err) {
      if (!cached?.hasAddress) {
        setAddressInfo(null);
        setAddressError(receiptActionError(err, "Couldn’t load your forwarding address."));
        const consent = await fetchOcrConsent().catch(() => null);
        if (consent) setOcrConsentAccepted(consent.ocrConsentAccepted);
      }
    } finally {
      setAddressLoading(false);
    }
  }, [accountId]);

  const loadDocs = useCallback(async () => {
    if (docsLoadInFlightRef.current) return;
    docsLoadInFlightRef.current = true;
    const cached = getCachedReceiptState(accountId);
    if (!cached?.hasDocuments) setDocsLoading(true);
    try {
      const [docsRes, statsRes] = await Promise.allSettled([
        listDocuments(),
        fetchReceiptMetrics(),
      ]);
      if (docsRes.status === "fulfilled") {
        setDocuments(docsRes.value);
        setInboxError("");
        setCachedReceiptState(accountId, {
          documents: docsRes.value,
          hasDocuments: true,
          metrics: statsRes.status === "fulfilled" ? statsRes.value : undefined,
        });
      } else if (!cached?.hasDocuments) {
        setInboxError("Couldn’t load your received documents.");
      }
      if (statsRes.status === "fulfilled") {
        setMetrics(statsRes.value);
      }
    } finally {
      setDocsLoading(false);
      docsLoadInFlightRef.current = false;
    }
  }, [accountId]);

  useEffect(() => {
    void loadAddress();
    void loadDocs();
  }, [loadAddress, loadDocs]);

  // M12: detect single-row transition from Reading/Queued -> Ready or Failed
  useEffect(() => {
    const prev = prevStatusRef.current;
    const changed = new Set<string>();
    for (const doc of documents) {
      const oldStatus = prev.get(doc.id);
      if (
        (oldStatus === "reading" || oldStatus === "queued") &&
        (doc.ocrStatus === "ready" || doc.ocrStatus === "failed")
      ) {
        changed.add(doc.id);
      }
    }
    const nextMap = new Map<string, ReceiptDocumentItem["ocrStatus"]>();
    for (const doc of documents) {
      nextMap.set(doc.id, doc.ocrStatus);
    }
    prevStatusRef.current = nextMap;

    if (changed.size > 0) {
      setTransitionedIds(changed);
      const timer = window.setTimeout(() => setTransitionedIds(new Set()), 220);
      return () => window.clearTimeout(timer);
    }
  }, [documents]);

  useEffect(() => {
    if (addressLoading || docsLoading) return;
    const hash = window.location.hash;
    if (hash !== "#receipt-inbox" && hash !== "#receipt-consent") return;
    const target = document.getElementById(hash.slice(1));
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }, [addressLoading, docsLoading]);

  async function handleCopy() {
    if (!addressInfo?.address) return;
    setError("");
    try {
      await navigator.clipboard.writeText(addressInfo.address);
      setCopied(true);
      setNotice("Forwarding address copied to clipboard.");
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setNotice("Copy the address directly from the box above.");
    }
  }

  async function handleRotate() {
    if (addressBusy) return;
    setAddressBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await rotateReceiptAddress();
      setAddressInfo(updated);
      setCachedReceiptState(accountId, { addressInfo: updated, hasAddress: true });
      setNotice("Generated a new forwarding address. The previous address is now disabled.");
    } catch (err) {
      setError(receiptActionError(err, "Couldn’t rotate your forwarding address. Try again."));
    } finally {
      setAddressBusy(false);
    }
  }

  async function handleToggleActive() {
    if (!addressInfo || addressBusy) return;
    setAddressBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = addressInfo.active
        ? await disableReceiptAddress()
        : await enableReceiptAddress();
      setAddressInfo(updated);
      setCachedReceiptState(accountId, { addressInfo: updated, hasAddress: true });
      setNotice(
        updated.active
          ? "Email receipt forwarding enabled."
          : "Email receipt forwarding disabled. Incoming emails will be rejected.",
      );
    } catch (err) {
      setError(receiptActionError(err, "Couldn’t update forwarding status."));
    } finally {
      setAddressBusy(false);
    }
  }

  async function handleToggleConsent(next: boolean) {
    if (addressBusy) return;
    setAddressBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await setOcrConsent(next);
      setOcrConsentAccepted(updated.ocrConsentAccepted);
      if (addressInfo) {
        const nextAddr = { ...addressInfo, ocrConsentAccepted: updated.ocrConsentAccepted };
        setAddressInfo(nextAddr);
        setCachedReceiptState(accountId, { addressInfo: nextAddr, hasAddress: true });
      }
      setNotice(
        next
          ? "AI receipt scanning enabled. Forwarded and uploaded receipts will be read for your review."
          : "AI receipt scanning turned off. You can still attach files manually.",
      );
    } catch (err) {
      setError(receiptActionError(err, "Couldn’t update AI scanning consent."));
    } finally {
      setAddressBusy(false);
    }
  }

  async function handleUploadReceipt(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || uploading) return;

    setError("");
    setNotice("");
    if (file.size === 0) {
      setError("File is empty.");
      return;
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      setError("File exceeds the 10 MB size limit.");
      return;
    }

    setUploading(true);
    try {
      const runOcr = ocrConsentAccepted;
      const doc = await uploadDocumentFile(file, { runOcr });
      setDocuments((prev) => {
        const next = [doc, ...prev];
        setCachedReceiptState(accountId, { documents: next, hasDocuments: true });
        return next;
      });
      if (runOcr) {
        setNotice(`Reading ${doc.originalFilename}…`);
        const settled = doc.ocrStatus === "queued" || doc.ocrStatus === "reading" ? await followScan(doc.id) : doc;
        setNotice("");
        afterScan(settled);
      } else if (!runOcr) {
        setNotice(
          `Uploaded ${doc.originalFilename}. Turn on AI OCR consent to extract bill fields automatically.`,
        );
      }
    } catch (err) {
      setError(receiptActionError(err, "Couldn’t upload this receipt. Try again."));
    } finally {
      setUploading(false);
    }
  }

  async function handleOpenReview(doc: ReceiptDocumentItem) {
    if (!doc.candidateId || busyDocs[doc.id]) return;
    setBusyDocs((prev) => ({ ...prev, [doc.id]: "reviewing" }));
    setError("");
    try {
      setReviewCandidate(doc.candidateId);
    } finally {
      setBusyDocs((prev) => {
        const next = { ...prev };
        delete next[doc.id];
        return next;
      });
    }
  }

  async function handleScanDocument(doc: ReceiptDocumentItem) {
    if (!ocrConsentAccepted) {
      setError("Enable AI receipt scanning consent before scanning documents.");
      return;
    }
    if (busyDocs[doc.id]) return;
    setBusyDocs((prev) => ({ ...prev, [doc.id]: "scanning" }));
    // Mark this single row as Reading while extraction runs (L08, M12)
    setDocuments((prev) =>
      prev.map((d) =>
        d.id === doc.id ? { ...d, ocrStatus: "reading", ocrErrorMessage: null } : d,
      ),
    );
    setError("");
    setNotice("");
    try {
      const updated = await triggerDocumentExtract(doc.id);
      setDocuments((prev) => {
        const next = prev.map((d) => (d.id === updated.id ? updated : d));
        setCachedReceiptState(accountId, { documents: next, hasDocuments: true });
        return next;
      });
      afterScan(updated.ocrStatus === "queued" || updated.ocrStatus === "reading" ? await followScan(updated.id) : updated);
    } catch (err) {
      // Restore failed state on this specific row only
      setDocuments((prev) =>
        prev.map((d) =>
          d.id === doc.id
            ? {
                ...d,
                ocrStatus: "failed",
                ocrErrorMessage: receiptActionError(err, "Couldn’t read this document."),
              }
            : d,
        ),
      );
      if (err instanceof ApiError && err.code === "ocr_consent_required") {
        setError("Enable AI receipt scanning consent above before scanning documents.");
      } else {
        setError(receiptActionError(err, "Couldn’t scan this document. Try again."));
      }
    } finally {
      setBusyDocs((prev) => {
        const next = { ...prev };
        delete next[doc.id];
        return next;
      });
    }
  }

  async function handleDeleteDoc(doc: ReceiptDocumentItem) {
    if (busyDocs[doc.id]) return;
    setBusyDocs((prev) => ({ ...prev, [doc.id]: "deleting" }));
    setError("");
    setNotice("");
    try {
      await deleteDocument(doc.id);
      setDocuments((prev) => {
        const next = prev.filter((item) => item.id !== doc.id);
        setCachedReceiptState(accountId, { documents: next, hasDocuments: true });
        return next;
      });
      setNotice(`Deleted ${doc.originalFilename}.`);
    } catch (err) {
      setError(receiptActionError(err, "Couldn’t delete this document."));
    } finally {
      setBusyDocs((prev) => {
        const next = { ...prev };
        delete next[doc.id];
        return next;
      });
    }
  }

  return (
    <section
      className="pulse-card pulse-receipt-section"
      aria-labelledby="receipt-forwarding-heading"
    >
      <div className="pulse-section-head" style={{ marginBottom: 6 }}>
        <div>
          <h2 id="receipt-forwarding-heading" className="pulse-section-title">
            <EnvelopeSimpleIcon size={19} weight="bold" aria-hidden="true" />{" "}
            Receipt email forwarding &amp; OCR
          </h2>
          <p className="pulse-section-sub">
            Forward Thai or English receipts, insurance policies, and vehicle tax slips — review
            every field before saving.
          </p>
        </div>
      </div>

      {notice && (
        <p role="status" className="pulse-banner pulse-banner-notice" style={{ marginBottom: 10 }}>
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="pulse-banner pulse-banner-alert" style={{ marginBottom: 10 }}>
          {error}
        </p>
      )}

      {/* C-29: Unique unguessable receiving address — loads independently of inbox (L06) */}
      <div aria-busy={addressLoading}>
        {addressLoading ? (
          showAddressSkeleton ? (
            <SectionRowsSkeleton rows={1} testId="receipt-address-skeleton" />
          ) : null
        ) : addressInfo ? (
          <div className="pulse-address-panel">
            <div className="pulse-address-head">
              <span className="pulse-eyebrow-label" style={{ margin: 0 }}>
                Your private forwarding address
              </span>
              <span
                className={
                  addressInfo.active
                    ? "pulse-badge pulse-badge-paid"
                    : "pulse-badge pulse-badge-overdue"
                }
              >
                {addressInfo.active ? "Active" : "Disabled"}
              </span>
            </div>

            {addressInfo.active && addressInfo.address ? (
              <div className="pulse-address-box">
                <code data-testid="receipt-forwarding-address">{addressInfo.address}</code>
                <button
                  type="button"
                  className="pulse-btn pulse-btn-sm pulse-btn-accent"
                  disabled={addressBusy}
                  onClick={() => void handleCopy()}
                >
                  {copied ? (
                    <>
                      <CheckIcon size={14} weight="bold" aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <CopyIcon size={14} weight="bold" aria-hidden="true" />
                      Copy address
                    </>
                  )}
                </button>
              </div>
            ) : (
              <p className="pulse-section-sub" style={{ margin: "6px 0 8px" }}>
                Forwarding is paused. Any emails sent to your previous address are rejected.
              </p>
            )}

            <p className="pulse-address-security-note">
              Only emails sent from your verified address{" "}
              <strong>{addressInfo.verifiedSenderEmail}</strong> are accepted. Duplicate forwards
              are ignored automatically.
            </p>

            <div className="pulse-address-controls">
              {addressInfo.active && (
                <button
                  type="button"
                  className="pulse-btn pulse-btn-sm pulse-btn-surface"
                  disabled={addressBusy}
                  onClick={() => void handleRotate()}
                >
                  <ArrowsClockwiseIcon size={14} aria-hidden="true" />
                  Rotate address
                </button>
              )}
              <button
                type="button"
                className="pulse-btn pulse-btn-sm pulse-btn-surface"
                disabled={addressBusy}
                onClick={() => void handleToggleActive()}
              >
                <PowerIcon size={14} aria-hidden="true" />
                {addressInfo.active ? "Disable forwarding" : "Enable forwarding"}
              </button>
            </div>
          </div>
        ) : (
          <p role="alert" className="pulse-banner pulse-banner-alert">
            {addressError}
          </p>
        )}
      </div>

      {/* PDPA / AI OCR Consent switch */}
      <div id="receipt-consent" tabIndex={-1} className="pulse-switch-row" style={{ marginTop: 12 }}>
        <div className="pulse-switch-info">
          <strong>AI OCR receipt reading</strong>
          <small>
            Send only documents you upload or forward to an external vision AI to pre-fill
            bill fields for your review.
          </small>
        </div>
        <label
          className="pulse-toggle"
          data-hydrating={addressLoading || undefined}
        >
          <input
            type="checkbox"
            aria-label="Allow AI OCR receipt reading"
            checked={ocrConsentAccepted}
            disabled={addressBusy}
            onChange={(e) => void handleToggleConsent(e.target.checked)}
          />
          <span className="pulse-toggle-track" aria-hidden="true" />
        </label>
      </div>

      {/* Receipt Inbox — independent pending, empty, failure, and retry states (L06, L08, M12) */}
      <div id="receipt-inbox" tabIndex={-1} className="pulse-inbox-header">
        <div>
          <p className="pulse-eyebrow-label" style={{ margin: 0 }}>
            {docsLoading ? "Received documents" : `Received documents (${documents.length})`}
          </p>
          <p className="pulse-section-sub">
            {ocrConsentAccepted
              ? "Uploads are sent to external AI for review."
              : "File storage only. Enable AI reading above to scan."}
          </p>
        </div>
        <div>
          <button
            type="button"
            className="pulse-btn pulse-btn-sm pulse-btn-surface"
            disabled={uploading}
            onClick={() => uploadInputRef.current?.click()}
          >
            <UploadSimpleIcon size={15} aria-hidden="true" />
            <ActionLabel idle="Upload receipt" busy="Uploading…" isBusy={uploading} />
          </button>
          <input
            ref={uploadInputRef}
            type="file"
            aria-label="Upload receipt for OCR"
            className="pulse-sr-file"
            onChange={(e) => void handleUploadReceipt(e)}
          />
        </div>
      </div>

      <div aria-busy={docsLoading}>
        {inboxError ? (
          <InlineRetryCard
            message={inboxError}
            retrying={docsLoading}
            onRetry={() => void loadDocs()}
          />
        ) : docsLoading ? (
          showDocsSkeleton ? (
            <SectionRowsSkeleton
              rows={3}
              testId="receipt-inbox-skeleton"
              slowWait={slowDocsWait}
              slowLabel="Still loading your receipt inbox…"
            />
          ) : null
        ) : documents.length === 0 ? (
          <p className="pulse-section-sub" style={{ margin: "8px 0 0" }}>
            {addressInfo?.active
              ? "No receipts received yet. Forward a receipt email to your address above or upload a JPEG, PNG, or PDF."
              : "No receipts received yet. You can upload a JPEG, PNG, or PDF."}
          </p>
        ) : (
          <ul className="pulse-inbox-list" aria-label="Receipt inbox">
            {documents.map((doc) => {
              const rowBusy = busyDocs[doc.id];
              const isScanning = rowBusy === "scanning";
              const badge = statusBadge(doc, isScanning);
              const canReview = !isScanning && canReviewReceipt(doc);
              const isFailed = !isScanning && doc.ocrStatus === "failed";
              return (
                <li
                  key={doc.id}
                  className="pulse-inbox-row"
                  data-status={isScanning ? "reading" : doc.ocrStatus}
                  data-transitioned={transitionedIds.has(doc.id) || undefined}
                >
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
                          {badge.isReading && (
                            <span className="pulse-updating-dot" aria-hidden="true" />
                          )}
                          {badge.label}
                        </span>
                      </div>
                      <small>
                        {doc.source === "email" ? "Forwarded email" : "Uploaded"} ·{" "}
                        {mimeShortLabel(doc.mimeType)} · {formatFileSize(doc.sizeBytes)}
                        {doc.subscriptionName ? ` · Linked to ${doc.subscriptionName}` : ""}
                      </small>
                      {isFailed && doc.ocrErrorMessage && (
                        <small className="pulse-inbox-err">{doc.ocrErrorMessage}</small>
                      )}
                    </div>
                  </div>

                  <div className="pulse-attach-actions">
                    {canReview && (
                      <button
                        type="button"
                        className="pulse-btn pulse-btn-sm pulse-btn-accent"
                        disabled={Boolean(rowBusy)}
                        onClick={() => void handleOpenReview(doc)}
                      >
                        <EyeIcon size={14} weight="bold" aria-hidden="true" />
                        <ActionLabel
                          idle="Review & save"
                          busy="Opening…"
                          isBusy={rowBusy === "reviewing"}
                        />
                      </button>
                    )}
                    {isFailed && !doc.candidateId && (
                      <>
                        <button
                          type="button"
                          className="pulse-btn pulse-btn-sm pulse-btn-surface"
                          disabled={Boolean(rowBusy) || !ocrConsentAccepted}
                          aria-label={`Retry ${doc.originalFilename}`}
                          onClick={() => void handleScanDocument(doc)}
                        >
                          <ArrowsClockwiseIcon size={14} aria-hidden="true" />
                          <ActionLabel
                            idle="Retry"
                            busy="Retrying…"
                            isBusy={isScanning}
                          />
                        </button>
                        <Link
                          href="/app/bills/?add=1"
                          className="pulse-btn pulse-btn-sm pulse-btn-surface"
                        >
                          Enter manually
                        </Link>
                      </>
                    )}
                    {doc.ocrStatus === "none" && !doc.candidateId && (
                      <button
                        type="button"
                        className="pulse-btn pulse-btn-sm pulse-btn-surface"
                        disabled={Boolean(rowBusy) || !ocrConsentAccepted}
                        onClick={() => void handleScanDocument(doc)}
                      >
                        <ScanIcon size={14} aria-hidden="true" />
                        <ActionLabel
                          idle="Scan"
                          busy="Scanning…"
                          isBusy={isScanning}
                        />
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
                      onClick={() => void handleDeleteDoc(doc)}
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

      {metrics && metrics.confirmedCount > 0 && (
        <p className="pulse-metrics-foot pulse-tabular">
          OCR accuracy tracker: {metrics.confirmedCount}{" "}
          {metrics.confirmedCount === 1 ? "receipt" : "receipts"} confirmed ·{" "}
          {metrics.fixRate !== null
            ? `${(metrics.fixRate * 100).toFixed(1)}% of fields edited by you`
            : "0% edited"}
        </p>
      )}

      {reviewCandidate && (
        <CandidateReviewDialog
          candidateId={reviewCandidate}
          onClose={(message) => {
            setReviewCandidate(null);
            void loadDocs();
            if (message) {
              onBillChanged(null);
              setNotice(message);
            }
          }}
        />
      )}
    </section>
  );
}
