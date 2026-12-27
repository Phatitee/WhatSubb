"use client";
import { useCallback, useEffect, useState } from "react";
import {
  ArrowsClockwiseIcon,
  CheckIcon,
  CopyIcon,
  EnvelopeSimpleIcon,
  PowerIcon,
} from "@phosphor-icons/react";
import {
  disableReceiptAddress,
  enableReceiptAddress,
  fetchOcrConsent,
  fetchReceiptAddress,
  fetchReceiptMetrics,
  receiptActionError,
  rotateReceiptAddress,
  setOcrConsent,
  type ReceiptAddressInfo,
  type ReceiptMetrics,
} from "../lib/receipts-api";
import {
  getCachedReceiptState,
  setCachedReceiptState,
} from "../lib/session-cache";
import { receiptsCatalog } from "../lib/i18n/messages/receipts";
import { useCatalog, useMessages } from "../lib/i18n/react";
import { InlineRetryCard, SectionRowsSkeleton, useDelayedVisible } from "./loading-ui";

/**
 * Account-level receipt settings: the private forwarding address and consent for AI reading.
 * Scanning and the list of received receipts live in Add a bill › Scan receipt.
 */
export function ReceiptForwardingSection({ accountId }: { accountId: string }) {
  const common = useMessages();
  const t = useCatalog(receiptsCatalog).forwarding;
  const initialReceipt = getCachedReceiptState(accountId);
  const [addressInfo, setAddressInfo] = useState<ReceiptAddressInfo | null>(
    () => initialReceipt?.addressInfo ?? null,
  );
  const [metrics, setMetrics] = useState<ReceiptMetrics | null>(
    () => initialReceipt?.metrics ?? null,
  );
  const [addressLoading, setAddressLoading] = useState(
    () => !(initialReceipt?.hasAddress),
  );
  const [addressError, setAddressError] = useState("");
  const [ocrConsentAccepted, setOcrConsentAccepted] = useState(
    () => initialReceipt?.addressInfo?.ocrConsentAccepted ?? false,
  );
  const [addressBusy, setAddressBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const showAddressSkeleton = useDelayedVisible(addressLoading, 250);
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
        setAddressError(receiptActionError(err, t.loadAddressError));
        const consent = await fetchOcrConsent().catch(() => null);
        if (consent) setOcrConsentAccepted(consent.ocrConsentAccepted);
      }
    } finally {
      setAddressLoading(false);
    }
  }, [accountId, t.loadAddressError]);

  useEffect(() => {
    void loadAddress();
    fetchReceiptMetrics()
      .then((next) => {
        setMetrics(next);
        setCachedReceiptState(accountId, { metrics: next });
      })
      .catch(() => {
        // The accuracy line is optional.
      });
  }, [accountId, loadAddress]);

  useEffect(() => {
    if (addressLoading) return;
    if (window.location.hash !== "#receipt-consent") return;
    const target = document.getElementById("receipt-consent");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }, [addressLoading]);

  async function handleCopy() {
    if (!addressInfo?.address) return;
    setError("");
    try {
      await navigator.clipboard.writeText(addressInfo.address);
      setCopied(true);
      setNotice(t.copiedNotice);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setNotice(t.copyFallbackNotice);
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
      setNotice(t.rotatedNotice);
    } catch (err) {
      setError(receiptActionError(err, t.rotateFailed));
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
      setNotice(updated.active ? t.enabledNotice : t.disabledNotice);
    } catch (err) {
      setError(receiptActionError(err, t.toggleFailed));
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
      setNotice(next ? t.consentOnNotice : t.consentOffNotice);
    } catch (err) {
      setError(receiptActionError(err, t.consentFailed));
    } finally {
      setAddressBusy(false);
    }
  }

  return (
    <section
      id="receipt-forwarding"
      className="pulse-card pulse-receipt-section"
      aria-labelledby="receipt-forwarding-heading"
    >
      <div className="pulse-section-head" style={{ marginBottom: 6 }}>
        <div>
          <h2 id="receipt-forwarding-heading" className="pulse-section-title">
            <EnvelopeSimpleIcon size={19} weight="bold" aria-hidden="true" />{" "}
            {t.heading}
          </h2>
          <p className="pulse-section-sub">{t.subtitle}</p>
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
        {addressError && !addressInfo ? (
          <InlineRetryCard message={addressError} retrying={addressLoading} onRetry={() => void loadAddress()} />
        ) : addressLoading ? (
          showAddressSkeleton ? (
            <SectionRowsSkeleton rows={1} testId="receipt-address-skeleton" />
          ) : null
        ) : addressInfo ? (
          <div className="pulse-address-panel">
            <div className="pulse-address-head">
              <span className="pulse-eyebrow-label" style={{ margin: 0 }}>
                {t.privateAddressLabel}
              </span>
              <span
                className={
                  addressInfo.active
                    ? "pulse-badge pulse-badge-paid"
                    : "pulse-badge pulse-badge-overdue"
                }
              >
                {addressInfo.active ? t.activeBadge : t.disabledBadge}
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
                      {common.actions.copied}
                    </>
                  ) : (
                    <>
                      <CopyIcon size={14} weight="bold" aria-hidden="true" />
                      {t.copyAddress}
                    </>
                  )}
                </button>
              </div>
            ) : (
              <p className="pulse-section-sub" style={{ margin: "6px 0 8px" }}>
                {t.pausedNote}
              </p>
            )}

            <p className="pulse-address-security-note">
              {t.verifiedSenderBefore}
              <strong>{addressInfo.verifiedSenderEmail}</strong>
              {t.verifiedSenderAfter}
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
                  {t.rotateAddress}
                </button>
              )}
              <button
                type="button"
                className="pulse-btn pulse-btn-sm pulse-btn-surface"
                disabled={addressBusy}
                onClick={() => void handleToggleActive()}
              >
                <PowerIcon size={14} aria-hidden="true" />
                {addressInfo.active ? t.disableForwarding : t.enableForwarding}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* PDPA / AI OCR Consent switch */}
      <div id="receipt-consent" tabIndex={-1} className="pulse-switch-row" style={{ marginTop: 12 }}>
        <div className="pulse-switch-info">
          <strong>{t.aiOcrTitle}</strong>
          <small>{t.aiOcrDesc}</small>
        </div>
        <label
          className="pulse-toggle"
          data-hydrating={addressLoading || undefined}
        >
          <input
            type="checkbox"
            aria-label={t.aiOcrAria}
            checked={ocrConsentAccepted}
            disabled={addressBusy}
            onChange={(e) => void handleToggleConsent(e.target.checked)}
          />
          <span className="pulse-toggle-track" aria-hidden="true" />
        </label>
      </div>

      <div className="pulse-inbox-header">
        <p className="pulse-section-sub">{t.inboxHint}</p>
      </div>

      {metrics && metrics.confirmedCount > 0 && (
        <p className="pulse-metrics-foot pulse-tabular">
          {t.accuracyStats(
            metrics.confirmedCount,
            metrics.fixRate !== null ? (metrics.fixRate * 100).toFixed(1) : null,
          )}
        </p>
      )}

    </section>
  );
}
