"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowSquareOutIcon,
  FilePdfIcon,
  ImageIcon,
  PaperclipIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { MAX_DOCUMENT_BYTES } from "../lib/receipt-ocr";
import {
  deleteDocument,
  documentContentUrl,
  formatFileSize,
  listDocuments,
  mimeShortLabel,
  receiptActionError,
  uploadDocumentFile,
  type ReceiptDocumentItem,
} from "../lib/receipts-api";
import { ApiError } from "../lib/tracker-api";
import { receiptsCatalog } from "../lib/i18n/messages/receipts";
import { useCatalog, useMessages } from "../lib/i18n/react";
import {
  ActionLabel,
  InlineRetryCard,
  SectionRowsSkeleton,
  useDelayedVisible,
  useSlowWait,
} from "./loading-ui";

export function BillAttachmentsCard({
  subscriptionId,
  disabled,
}: {
  subscriptionId: string;
  disabled?: boolean;
}) {
  const common = useMessages();
  const rT = useCatalog(receiptsCatalog);
  const t = rT.attachments;
  const scanT = rT.scan;
  const [docs, setDocs] = useState<ReceiptDocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const loadInFlightRef = useRef(false);

  const showSkeleton = useDelayedVisible(loading, 250);
  const slowWait = useSlowWait(loading, 5000);

  const load = useCallback(async () => {
    if (loadInFlightRef.current) return;
    loadInFlightRef.current = true;
    setLoading(true);
    setLoadError("");
    try {
      const items = await listDocuments({ subscriptionId });
      setDocs(items);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        // Degrade silently if endpoint is unmounted in isolated static mocks
        setDocs([]);
      } else {
        setLoadError(t.loadError);
      }
    } finally {
      setLoading(false);
      loadInFlightRef.current = false;
    }
  }, [subscriptionId, t.loadError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || uploading) return;

    setError("");
    setNotice("");

    if (file.size === 0) {
      setError(scanT.fileEmpty);
      return;
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      setError(scanT.fileTooLarge);
      return;
    }

    setUploading(true);
    try {
      const uploaded = await uploadDocumentFile(file, {
        subscriptionId,
        runOcr: false,
      });
      setDocs((prev) => [uploaded, ...prev]);
      setLoadError("");
      setNotice(
        uploaded.duplicateOfDocumentId
          ? t.attachedDuplicate(uploaded.originalFilename)
          : t.attached(uploaded.originalFilename),
      );
    } catch (err) {
      setError(receiptActionError(err, t.attachFailed));
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(doc: ReceiptDocumentItem) {
    if (deletingId) return;
    setDeletingId(doc.id);
    setError("");
    setNotice("");
    try {
      await deleteDocument(doc.id);
      setDocs((prev) => prev.filter((item) => item.id !== doc.id));
      setNotice(scanT.deletedFile(doc.originalFilename));
    } catch (err) {
      setError(receiptActionError(err, t.deleteFailed));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="pulse-card" aria-label={t.ariaLabel} aria-busy={loading || uploading}>
      <div className="pulse-section-head" style={{ marginBottom: 8 }}>
        <div>
          <h3 className="pulse-section-title">{t.title}</h3>
          <p className="pulse-section-sub">{t.subtitle}</p>
        </div>
        <button
          type="button"
          className="pulse-btn pulse-btn-sm pulse-btn-surface"
          disabled={disabled || uploading}
          onClick={() => fileInputRef.current?.click()}
        >
          <PaperclipIcon size={15} aria-hidden="true" />
          <ActionLabel idle={t.attachFile} busy={scanT.uploading} isBusy={uploading} />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          aria-label={t.attachAria}
          className="pulse-sr-file"
          onChange={(e) => void handleFileChange(e)}
        />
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

      {loadError ? (
        <InlineRetryCard
          message={loadError}
          retrying={loading}
          onRetry={() => void load()}
        />
      ) : loading ? (
        showSkeleton ? (
          <SectionRowsSkeleton
            rows={2}
            testId="attachments-skeleton"
            slowWait={slowWait}
            slowLabel={t.stillLoading}
          />
        ) : null
      ) : docs.length === 0 ? (
        <p className="pulse-section-sub" style={{ margin: 0 }}>
          {t.empty}
        </p>
      ) : (
        <ul className="pulse-attach-list">
          {docs.map((doc) => (
            <li key={doc.id} className="pulse-attach-row">
              <div className="pulse-attach-info">
                <span className="pulse-attach-icon" aria-hidden="true">
                  {doc.mimeType === "application/pdf" ? (
                    <FilePdfIcon size={18} weight="bold" />
                  ) : (
                    <ImageIcon size={18} weight="bold" />
                  )}
                </span>
                <div className="pulse-attach-meta">
                  <strong>{doc.originalFilename}</strong>
                  <small>
                    {mimeShortLabel(doc.mimeType)} · {formatFileSize(doc.sizeBytes)}
                  </small>
                </div>
              </div>
              <div className="pulse-attach-actions">
                <a
                  href={documentContentUrl(doc.id)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pulse-btn pulse-btn-sm pulse-btn-surface"
                >
                  <ArrowSquareOutIcon size={14} aria-hidden="true" />
                  {scanT.viewBtn}
                </a>
                <button
                  type="button"
                  className="pulse-btn pulse-btn-sm pulse-btn-danger-outline"
                  aria-label={scanT.deleteFileAria(doc.originalFilename)}
                  disabled={disabled || deletingId === doc.id}
                  onClick={() => void handleDelete(doc)}
                >
                  <TrashIcon size={14} aria-hidden="true" />
                  <ActionLabel
                    idle={common.actions.delete}
                    busy={t.deleting}
                    isBusy={deletingId === doc.id}
                  />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
