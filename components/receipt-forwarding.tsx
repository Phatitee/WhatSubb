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
import { SectionRowsSkeleton, useDelayedVisible } from "./loading-ui";

/**
 * Account-level receipt settings: the private forwarding address and consent for AI reading.
 * Scanning and the list of received receipts live in Add a bill › Scan receipt.
 */
export function ReceiptForwardingSection({ accountId }: { accountId: string }) {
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
        setAddressError(receiptActionError(err, "Couldn’t load your forwarding address."));
        const consent = await fetchOcrConsent().catch(() => null);
        if (consent) setOcrConsentAccepted(consent.ocrConsentAccepted);
      }
    } finally {
      setAddressLoading(false);
    }
  }, [accountId]);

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

      <div className="pulse-inbox-header">
        <p className="pulse-section-sub">
          Receipts you forward wait in Pending Review until you confirm them. To scan one, use Add bill.
        </p>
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

    </section>
  );
}
