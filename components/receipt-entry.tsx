"use client";
import { useEffect, useState } from "react";
import { TrayIcon } from "@phosphor-icons/react";
import { canReviewReceipt, listDocuments } from "../lib/receipts-api";
import { getCachedReceiptState } from "../lib/session-cache";
import { useAddFlow } from "./add-flow-context";

/**
 * Opens the scan step of the Add a bill overlay, where earlier receipts, running scans and
 * retries live. The page stays where it is.
 */
export function ReceiptInboxLink({ accountId }: { accountId?: string }) {
  const flow = useAddFlow();
  const [count, setCount] = useState<number | null>(() => {
    const cached = accountId ? getCachedReceiptState(accountId) : null;
    return cached?.hasDocuments ? cached.documents.filter(canReviewReceipt).length : null;
  });
  useEffect(() => {
    let active = true;
    listDocuments().then(docs => {
      if (active) setCount(docs.filter(canReviewReceipt).length);
    }).catch(() => {
      // Keep the receipts entry reachable when its count cannot be loaded.
    });
    return () => { active = false; };
  }, []);

  return (
    <button
      type="button"
      className="pulse-section-link"
      aria-haspopup="dialog"
      onClick={(event) => flow?.openStep("scan", event.currentTarget)}
    >
      <TrayIcon size={18} aria-hidden="true" /> Receipt inbox
      {count !== null && <span className="pulse-badge pulse-badge-soft">{count} to review</span>}
    </button>
  );
}
