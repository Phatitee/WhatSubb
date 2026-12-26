"use client";
import { useEffect, useMemo, useState } from "react";
import { CopyIcon, DownloadSimpleIcon, ShareNetworkIcon } from "@phosphor-icons/react";
import { shareQrFile } from "../lib/qr-image";
import { bahtAmount, shareMessage, thaiPeriod } from "../lib/splits";
import { loadShareQr, splitError, type ShareQr } from "../lib/splits-api";
import { useCatalog, useLocale } from "../lib/i18n/react";
import { receiptsCatalog } from "../lib/i18n/messages/receipts";
import { StackedDialog } from "./promptpay";

/**
 * The QR for one friend's share. The owner always sends it: this only opens the device's share
 * sheet, saves the picture or copies the message. None of these marks the share as paid.
 */
export function ShareQrDialog({
  billId,
  shareId,
  friend,
  onClose,
  onStale,
}: {
  billId: string;
  shareId: string;
  friend: string;
  onClose: () => void;
  onStale: (message: string) => void;
}) {
  const { locale } = useLocale();
  const t = useCatalog(receiptsCatalog).split.qr;
  const [qr, setQr] = useState<ShareQr | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const next = await loadShareQr(billId, shareId);
        // Made before the tap: iOS opens the share sheet only straight from a tap.
        const picture = await shareQrFile(next);
        if (!active) return;
        setQr(next);
        setFile(picture);
        setMessage(shareMessage(next));
      } catch (err) {
        if (!active) return;
        const { message: text, stale } = splitError(err, t.makeFailed, locale);
        if (stale) onStale(text);
        else setError(text);
      }
    })();
    return () => {
      active = false;
    };
    // Only the share decides what to load; the parent passes a new onStale on every render.
  }, [billId, shareId]);

  const url = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);

  const canShare = useMemo(() => {
    if (!file || typeof navigator === "undefined" || typeof navigator.share !== "function") return false;
    return navigator.canShare?.({ files: [file] }) ?? false;
  }, [file]);

  function share() {
    if (!file) return;
    setStatus("");
    setError("");
    navigator.share({ files: [file], text: message }).then(
      () => setStatus(t.sharedNotice),
      (err: unknown) => {
        if ((err as { name?: string })?.name === "AbortError") return;
        setError(t.shareFailed);
      },
    );
  }

  async function copy() {
    setError("");
    try {
      await navigator.clipboard.writeText(message);
      setStatus(t.messageCopied);
    } catch {
      setStatus("");
      setError(t.copyFailed);
    }
  }

  return (
    <StackedDialog title={t.title(friend)} onClose={onClose}>
      {() => (
        <>
          {!qr && !error && <p role="status" className="pulse-section-sub">{t.makingQr}</p>}
          {qr && url && (
            <>
              <img
                className="pulse-split-qr"
                src={url}
                width={1080}
                height={1440}
                alt={t.qrAlt(bahtAmount(qr.amountInMinorUnits), qr.displayName, qr.service, thaiPeriod(qr.cycle, qr.dueDate))}
              />
              <label className="pulse-field">
                <span>{t.messageLabel}</span>
                <textarea
                  className="pulse-input"
                  name="shareMessage"
                  lang="th"
                  rows={3}
                  maxLength={300}
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                />
              </label>
              <div className="pulse-split-share">
                {canShare && (
                  <button type="button" className="pulse-btn pulse-btn-accent" onClick={share}>
                    <ShareNetworkIcon size={16} aria-hidden="true" />
                    {t.shareBtn}
                  </button>
                )}
                <a className={`pulse-btn ${canShare ? "pulse-btn-surface" : "pulse-btn-accent"}`} href={url} download={file?.name}>
                  <DownloadSimpleIcon size={16} aria-hidden="true" />
                  {t.saveImageBtn}
                </a>
                <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => void copy()}>
                  <CopyIcon size={16} aria-hidden="true" />
                  {t.copyMessageBtn}
                </button>
              </div>
              <p className="pulse-field-hint">
                {canShare ? t.hintCanShare : t.hintNoShare}
              </p>
            </>
          )}
          {status && <p role="status" className="pulse-banner pulse-banner-notice">{status}</p>}
          {error && <p role="alert" className="pulse-banner pulse-banner-alert">{error}</p>}
        </>
      )}
    </StackedDialog>
  );
}
