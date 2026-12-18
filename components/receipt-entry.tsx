"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ScanIcon, TrayIcon } from "@phosphor-icons/react";
import { canReviewReceipt, fetchOcrConsent, listDocuments } from "../lib/receipts-api";
import { getCachedReceiptState } from "../lib/session-cache";

export function ReceiptInboxLink({ accountId }: { accountId?: string }) {
  const [count, setCount] = useState<number | null>(() => {
    const cached = accountId ? getCachedReceiptState(accountId) : null;
    return cached?.hasDocuments ? cached.documents.filter(canReviewReceipt).length : null;
  });
  useEffect(() => {
    let active = true;
    listDocuments().then(docs => {
      if (active) setCount(docs.filter(canReviewReceipt).length);
    }).catch(() => {
      // Keep the inbox reachable when its count cannot be loaded.
    });
    return () => { active = false; };
  }, []);

  return (
    <Link className="pulse-section-link" href="/app/account/#receipt-inbox">
      <TrayIcon size={18} aria-hidden="true" /> Receipt inbox
      {count !== null && <span className="pulse-badge pulse-badge-soft">{count} to review</span>}
    </Link>
  );
}

export function ReceiptEntry({ onManual }: { onManual: () => void }) {
  const [consent, setConsent] = useState<"unknown" | "unavailable" | "accepted" | "required">("unknown");
  useEffect(() => {
    let active = true;
    fetchOcrConsent().then(result => {
      if (active) setConsent(result.ocrConsentAccepted === true ? "accepted" : "required");
    }).catch(() => {
      if (active) setConsent("unavailable");
    });
    return () => { active = false; };
  }, []);

  return (
    <div className="pulse-receipt-entry">
      <button type="button" className="pulse-btn pulse-btn-dark" onClick={onManual}>Enter manually</button>
      {(consent === "accepted" || consent === "required") && (
        <Link className="pulse-btn pulse-btn-surface"
          href={consent === "accepted" ? "/app/account/#receipt-inbox" : "/app/account/#receipt-consent"}>
          <ScanIcon size={16} aria-hidden="true" /> Scan receipt
        </Link>
      )}
      <p className="pulse-section-sub">
        {consent === "required" ? "AI scanning requires your consent in Account before sharing a receipt with an external provider."
          : consent === "accepted" ? "Choose a file in Account for external AI scanning, then review the details before saving."
          : consent === "unavailable" ? "Scanning is unavailable. You can still enter a bill here."
          : "Pick a template or enter your billing details."}
      </p>
    </div>
  );
}
