"use client";
import { useCallback, useEffect, useRef, useState } from "react";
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
  disableReceiptAddress,
  documentContentUrl,
  enableReceiptAddress,
  fetchOcrConsent,
  fetchReceiptAddress,
  fetchReceiptMetrics,
  formatFileSize,
  getCandidate,
  listDocuments,
  mimeShortLabel,
  receiptActionError,
  rotateReceiptAddress,
  setOcrConsent,
  triggerDocumentExtract,
  uploadDocumentFile,
  type ReceiptAddressInfo,
  type ReceiptCandidate,
  type ReceiptDocumentItem,
  type ReceiptMetrics,
} from "../lib/receipts-api";
import { ApiError, type ApiSubscriptionRow, type TrackerBill } from "../lib/tracker-api";
import { ReceiptReviewDialog } from "./receipt-review-dialog";

function statusBadge(doc: ReceiptDocumentItem): {
  label: string;
  className: string;
} {
  if (doc.candidateState === "confirmed") {
    return { label: "Saved", className: "pulse-badge pulse-badge-paid" };
  }
  if (doc.candidateState === "skipped") {
    return { label: "Skipped", className: "pulse-badge pulse-badge-soft" };
  }
  if (doc.ocrStatus === "queued" || doc.ocrStatus === "reading") {
    return { label: "Reading", className: "pulse-badge pulse-badge-trial" };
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
  bills,
  onBillChanged,
}: {
  bills: readonly TrackerBill[];
  onBillChanged: (row: ApiSubscriptionRow | null) => void;
}) {
  const [addressInfo, setAddressInfo] = useState<ReceiptAddressInfo | null>(null);
  const [documents, setDocuments] = useState<ReceiptDocumentItem[]>([]);
  const [metrics, setMetrics] = useState<ReceiptMetrics | null>(null);
  const [addressError, setAddressError] = useState("");
  const [inboxError, setInboxError] = useState("");
  const [ocrConsentAccepted, setOcrConsentAccepted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [reviewCandidate, setReviewCandidate] = useState<ReceiptCandidate | null>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const loadInbox = useCallback(async () => {
    setLoading(true);
    try {
      const [addr, docs, stats] = await Promise.allSettled([
        fetchReceiptAddress(),
        listDocuments(),
        fetchReceiptMetrics(),
      ]);
      if (addr.status === "fulfilled") {
        setAddressInfo(addr.value);
        setOcrConsentAccepted(addr.value.ocrConsentAccepted);
        setAddressError("");
      } else {
        setAddressInfo(null);
        setAddressError(receiptActionError(addr.reason, "Couldn’t load your forwarding address."));
        const consent = await fetchOcrConsent().catch(() => null);
        if (consent) setOcrConsentAccepted(consent.ocrConsentAccepted);
      }
      if (docs.status === "fulfilled") {
        setDocuments(docs.value);
        setInboxError("");
      } else {
        setInboxError("Couldn’t load your received documents.");
      }
      setMetrics(stats.status === "fulfilled" ? stats.value : null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  useEffect(() => {
    if (loading) return;
    const hash = window.location.hash;
    if (hash !== "#receipt-inbox" && hash !== "#receipt-consent") return;
    const target = document.getElementById(hash.slice(1));
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }, [loading]);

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
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await rotateReceiptAddress();
      setAddressInfo(updated);
      setNotice("Generated a new forwarding address. The previous address is now disabled.");
    } catch (err) {
      setError(receiptActionError(err, "Couldn’t rotate your forwarding address. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleActive() {
    if (!addressInfo) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = addressInfo.active
        ? await disableReceiptAddress()
        : await enableReceiptAddress();
      setAddressInfo(updated);
      setNotice(
        updated.active
          ? "Email receipt forwarding enabled."
          : "Email receipt forwarding disabled. Incoming emails will be rejected.",
      );
    } catch (err) {
      setError(receiptActionError(err, "Couldn’t update forwarding status."));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleConsent(next: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await setOcrConsent(next);
      setOcrConsentAccepted(updated.ocrConsentAccepted);
      setNotice(
        next
          ? "AI receipt scanning enabled. Forwarded and uploaded receipts will be read for your review."
          : "AI receipt scanning turned off. You can still attach files manually.",
      );
    } catch (err) {
      setError(receiptActionError(err, "Couldn’t update AI scanning consent."));
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadReceipt(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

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

    setBusy(true);
    try {
      const runOcr = ocrConsentAccepted;
      const doc = await uploadDocumentFile(file, { runOcr });
      setDocuments((prev) => [doc, ...prev]);
      if (doc.ocrStatus === "ready" && doc.candidateId) {
        const cand = await getCandidate(doc.candidateId);
        setReviewCandidate(cand);
      } else if (!runOcr) {
        setNotice(
          `Uploaded ${doc.originalFilename}. Turn on AI OCR consent to extract bill fields automatically.`,
        );
      } else if (doc.ocrStatus === "failed") {
        setError(
          doc.ocrErrorMessage ||
            "Could not read bill details from this file. Enter them manually instead.",
        );
      }
    } catch (err) {
      setError(receiptActionError(err, "Couldn’t upload this receipt. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenReview(doc: ReceiptDocumentItem) {
    if (!doc.candidateId) return;
    setBusy(true);
    setError("");
    try {
      const cand = await getCandidate(doc.candidateId);
      setReviewCandidate(cand);
    } catch {
      setError("Couldn’t load extracted receipt details.");
    } finally {
      setBusy(false);
    }
  }

  async function handleScanDocument(doc: ReceiptDocumentItem) {
    if (!ocrConsentAccepted) {
      setError("Enable AI receipt scanning consent before scanning documents.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await triggerDocumentExtract(doc.id);
      setDocuments((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
      if (updated.ocrStatus === "ready" && updated.candidateId) {
        const cand = await getCandidate(updated.candidateId);
        setReviewCandidate(cand);
      } else if (updated.ocrStatus === "failed") {
        setError(updated.ocrErrorMessage || "Could not read this document.");
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "ocr_consent_required") {
        setError("Enable AI receipt scanning consent above before scanning documents.");
      } else {
        setError(receiptActionError(err, "Couldn’t scan this document. Try again."));
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteDoc(doc: ReceiptDocumentItem) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await deleteDocument(doc.id);
      setDocuments((prev) => prev.filter((item) => item.id !== doc.id));
      setNotice(`Deleted ${doc.originalFilename}.`);
    } catch (err) {
      setError(receiptActionError(err, "Couldn’t delete this document."));
    } finally {
      setBusy(false);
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

      {loading ? (
        <p className="pulse-section-sub" style={{ margin: 0 }}>
          Loading receipt inbox…
        </p>
      ) : (
        <>
          {/* C-29: Unique unguessable receiving address */}
          {addressInfo ? <div className="pulse-address-panel">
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
                  disabled={busy}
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
                  disabled={busy}
                  onClick={() => void handleRotate()}
                >
                  <ArrowsClockwiseIcon size={14} aria-hidden="true" />
                  Rotate address
                </button>
              )}
              <button
                type="button"
                className="pulse-btn pulse-btn-sm pulse-btn-surface"
                disabled={busy}
                onClick={() => void handleToggleActive()}
              >
                <PowerIcon size={14} aria-hidden="true" />
                {addressInfo.active ? "Disable forwarding" : "Enable forwarding"}
              </button>
            </div>
          </div> : <p role="alert" className="pulse-banner pulse-banner-alert">{addressError}</p>}

          {/* PDPA / AI OCR Consent switch */}
          <div id="receipt-consent" tabIndex={-1} className="pulse-switch-row" style={{ marginTop: 12 }}>
            <div className="pulse-switch-info">
              <strong>AI OCR receipt reading</strong>
              <small>
                Send only documents you upload or forward to an external vision AI to pre-fill
                bill fields for your review.
              </small>
            </div>
            <label className="pulse-toggle">
              <input
                type="checkbox"
                aria-label="Allow AI OCR receipt reading"
                checked={ocrConsentAccepted}
                disabled={busy}
                onChange={(e) => void handleToggleConsent(e.target.checked)}
              />
              <span className="pulse-toggle-track" aria-hidden="true" />
            </label>
          </div>

          {/* Receipt Inbox */}
          <div id="receipt-inbox" tabIndex={-1} className="pulse-inbox-header">
            <div>
              <p className="pulse-eyebrow-label" style={{ margin: 0 }}>
                Received documents ({documents.length})
              </p>
              <p className="pulse-section-sub">{ocrConsentAccepted
                ? "Uploads are sent to external AI for review."
                : "File storage only. Enable AI reading above to scan."}</p>
            </div>
            <div>
              <button
                type="button"
                className="pulse-btn pulse-btn-sm pulse-btn-surface"
                disabled={busy}
                onClick={() => uploadInputRef.current?.click()}
              >
                <UploadSimpleIcon size={15} aria-hidden="true" />
                Upload receipt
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

          {inboxError ? (
            <p role="alert" className="pulse-banner pulse-banner-alert">{inboxError}</p>
          ) : documents.length === 0 ? (
            <p className="pulse-section-sub" style={{ margin: "8px 0 0" }}>
              {addressInfo?.active
                ? "No receipts received yet. Forward a receipt email to your address above or upload a JPEG, PNG, or PDF."
                : "No receipts received yet. You can upload a JPEG, PNG, or PDF."}
            </p>
          ) : (
            <ul className="pulse-inbox-list" aria-label="Receipt inbox">
              {documents.map((doc) => {
                const badge = statusBadge(doc);
                const canReview = canReviewReceipt(doc);
                return (
                  <li key={doc.id} className="pulse-inbox-row">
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
                          <span className={badge.className}>{badge.label}</span>
                        </div>
                        <small>
                          {doc.source === "email" ? "Forwarded email" : "Uploaded"} ·{" "}
                          {mimeShortLabel(doc.mimeType)} · {formatFileSize(doc.sizeBytes)}
                          {doc.subscriptionName ? ` · Linked to ${doc.subscriptionName}` : ""}
                        </small>
                        {doc.ocrStatus === "failed" && doc.ocrErrorMessage && (
                          <small className="pulse-inbox-err">{doc.ocrErrorMessage}</small>
                        )}
                      </div>
                    </div>

                    <div className="pulse-attach-actions">
                      {canReview && (
                        <button
                          type="button"
                          className="pulse-btn pulse-btn-sm pulse-btn-accent"
                          disabled={busy}
                          onClick={() => void handleOpenReview(doc)}
                        >
                          <EyeIcon size={14} weight="bold" aria-hidden="true" />
                          Review &amp; save
                        </button>
                      )}
                      {(doc.ocrStatus === "none" || doc.ocrStatus === "failed") &&
                        !doc.candidateId && (
                          <button
                            type="button"
                            className="pulse-btn pulse-btn-sm pulse-btn-surface"
                            disabled={busy || !ocrConsentAccepted}
                            onClick={() => void handleScanDocument(doc)}
                          >
                            <ScanIcon size={14} aria-hidden="true" />
                            Scan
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
                        disabled={busy}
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

          {metrics && metrics.confirmedCount > 0 && (
            <p className="pulse-metrics-foot pulse-tabular">
              OCR accuracy tracker: {metrics.confirmedCount}{" "}
              {metrics.confirmedCount === 1 ? "receipt" : "receipts"} confirmed ·{" "}
              {metrics.fixRate !== null
                ? `${(metrics.fixRate * 100).toFixed(1)}% of fields edited by you`
                : "0% edited"}
            </p>
          )}
        </>
      )}

      {reviewCandidate && (
        <ReceiptReviewDialog
          candidate={reviewCandidate}
          bills={bills}
          onClose={() => setReviewCandidate(null)}
          onDecided={(result) => {
            setReviewCandidate(null);
            onBillChanged(result.subscription);
            void loadInbox();
            setNotice(
              result.action === "create"
                ? "New bill created and receipt attached."
                : result.action === "update"
                  ? "Existing bill updated and receipt attached."
                  : "Receipt skipped. No bills were changed.",
            );
          }}
        />
      )}
    </section>
  );
}
