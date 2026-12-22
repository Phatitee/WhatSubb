"use client";
import { useEffect, useMemo, useState } from "react";
import { CopyIcon, DownloadSimpleIcon, ShareNetworkIcon } from "@phosphor-icons/react";
import { shareQrFile } from "../lib/qr-image";
import { bahtAmount, shareMessage, thaiPeriod } from "../lib/splits";
import { loadShareQr, splitError, type ShareQr } from "../lib/splits-api";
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
        const { message: text, stale } = splitError(err, "Couldn’t make the QR. Close this and try again.");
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
      () => setStatus("Shared. Mark the share as paid when you see the money in your account."),
      (err: unknown) => {
        if ((err as { name?: string })?.name === "AbortError") return;
        setError("Couldn’t open sharing. Save the image and copy the message instead.");
      },
    );
  }

  async function copy() {
    setError("");
    try {
      await navigator.clipboard.writeText(message);
      setStatus("Message copied.");
    } catch {
      setStatus("");
      setError("Couldn’t copy. Select the message and copy it yourself.");
    }
  }

  return (
    <StackedDialog title={`QR for ${friend}`} onClose={onClose}>
      {() => (
        <>
          {!qr && !error && <p role="status" className="pulse-section-sub">Making the QR…</p>}
          {qr && url && (
            <>
              <img
                className="pulse-split-qr"
                src={url}
                width={1080}
                height={1440}
                alt={`PromptPay QR: ${bahtAmount(qr.amountInMinorUnits)} baht to ${qr.displayName} for ${qr.service}, ${thaiPeriod(qr.cycle, qr.dueDate)}`}
              />
              <label className="pulse-field">
                <span>Message</span>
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
                    Share
                  </button>
                )}
                <a className={`pulse-btn ${canShare ? "pulse-btn-surface" : "pulse-btn-accent"}`} href={url} download={file?.name}>
                  <DownloadSimpleIcon size={16} aria-hidden="true" />
                  Save image
                </a>
                <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => void copy()}>
                  <CopyIcon size={16} aria-hidden="true" />
                  Copy message
                </button>
              </div>
              <p className="pulse-field-hint">
                {canShare
                  ? "Pick LINE or any app. If the app sends only the picture, copy the message and paste it."
                  : "This browser can’t share pictures. Save the image and copy the message, then send both."}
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
