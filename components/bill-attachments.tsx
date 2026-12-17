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
  uploadDocumentFile,
  type ReceiptDocumentItem,
} from "../lib/receipts-api";
import { ApiError } from "../lib/tracker-api";

export function BillAttachmentsCard({
  subscriptionId,
  disabled,
}: {
  subscriptionId: string;
  disabled?: boolean;
}) {
  const [docs, setDocs] = useState<ReceiptDocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const items = await listDocuments({ subscriptionId });
      setDocs(items);
    } catch {
      // Degrade silently if endpoint is unavailable in isolated static mocks
      setDocs([]);
    } finally {
      setLoading(false);
    }
  }, [subscriptionId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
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

    setUploading(true);
    try {
      const uploaded = await uploadDocumentFile(file, {
        subscriptionId,
        runOcr: false,
      });
      setDocs((prev) => [uploaded, ...prev]);
      setNotice(
        uploaded.duplicateOfDocumentId
          ? `Attached ${uploaded.originalFilename} (an identical file already exists in your account).`
          : `Attached ${uploaded.originalFilename}.`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.message && !err.message.startsWith("HTTP ")) {
        setError(err.message);
      } else {
        setError("Only JPEG, PNG, and PDF files up to 10 MB can be attached.");
      }
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(doc: ReceiptDocumentItem) {
    setDeletingId(doc.id);
    setError("");
    setNotice("");
    try {
      await deleteDocument(doc.id);
      setDocs((prev) => prev.filter((item) => item.id !== doc.id));
      setNotice(`Deleted ${doc.originalFilename}.`);
    } catch {
      setError("Couldn’t delete that attachment. Try again.");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="pulse-card" aria-label="Bill attachments">
      <div className="pulse-section-head" style={{ marginBottom: 8 }}>
        <div>
          <h3 className="pulse-section-title">Attachments</h3>
          <p className="pulse-section-sub">
            JPEG, PNG, or PDF up to 10 MB · visible only to you
          </p>
        </div>
        <button
          type="button"
          className="pulse-btn pulse-btn-sm pulse-btn-surface"
          disabled={disabled || uploading}
          onClick={() => fileInputRef.current?.click()}
        >
          <PaperclipIcon size={15} aria-hidden="true" />
          {uploading ? "Uploading…" : "Attach file"}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          aria-label="Attach document file"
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

      {loading ? (
        <p className="pulse-section-sub" style={{ margin: 0 }}>
          Loading attachments…
        </p>
      ) : docs.length === 0 ? (
        <p className="pulse-section-sub" style={{ margin: 0 }}>
          No receipts, policies, or tax slips attached yet.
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
                  View
                </a>
                <button
                  type="button"
                  className="pulse-btn pulse-btn-sm pulse-btn-danger-outline"
                  aria-label={`Delete ${doc.originalFilename}`}
                  disabled={disabled || deletingId === doc.id}
                  onClick={() => void handleDelete(doc)}
                >
                  <TrashIcon size={14} aria-hidden="true" />
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
