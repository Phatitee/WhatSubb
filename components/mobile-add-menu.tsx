"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { PencilSimpleLineIcon, PlusIcon, ScanIcon } from "@phosphor-icons/react";
import { fetchOcrConsent } from "../lib/receipts-api";

type ConsentState = "unknown" | "accepted" | "required" | "unavailable";

/** Where the scan option sends the user, matching the bill form's own "Scan receipt" link. */
export function scanReceiptHref(consent: ConsentState): string {
  return consent === "required" ? "/app/account/#receipt-consent" : "/app/account/#receipt-inbox";
}

function scanReceiptHint(consent: ConsentState): string {
  if (consent === "required") return "Turn on AI reading in Account first";
  if (consent === "unavailable") return "Scanning is unavailable right now";
  return "Upload a receipt and check what AI reads";
}

/**
 * Center "+" button of the mobile bottom dock. Opens a small menu with the two ways to add a bill:
 * typing the details into the bill form, or scanning a receipt in the Account receipt inbox.
 */
export function MobileAddMenu({
  enabled,
  closeKey,
  onManual,
}: {
  /** False until a signed-in account is known, and while the page is loading or saving bills. */
  enabled: boolean;
  /** Any change closes the menu (the active route). */
  closeKey: string;
  onManual?: (trigger: HTMLButtonElement) => void;
}) {
  const [open, setOpen] = useState(false);
  const [consent, setConsent] = useState<ConsentState>("unknown");
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const consentRequested = useRef(false);
  const menuId = useId();

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    setOpen(false);
  }, [closeKey]);

  useEffect(() => {
    if (!enabled) setOpen(false);
  }, [enabled]);

  // Ask once per page load whether receipt scanning needs consent, so the scan option
  // links straight to the right place in Account.
  useEffect(() => {
    if (!open || consentRequested.current) return;
    consentRequested.current = true;
    let active = true;
    fetchOcrConsent()
      .then((result) => {
        if (active) setConsent(result.ocrConsentAccepted === true ? "accepted" : "required");
      })
      .catch(() => {
        if (active) setConsent("unavailable");
      });
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const first = menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])');
    first?.focus();

    function handlePointer(event: PointerEvent) {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
      }
    }
    document.addEventListener("pointerdown", handlePointer);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("pointerdown", handlePointer);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open, close]);

  function handleMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [],
    );
    if (items.length === 0) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next = 0;
    if (event.key === "End") next = items.length - 1;
    else if (event.key === "ArrowDown") next = (current + 1) % items.length;
    else if (event.key === "ArrowUp") next = (current - 1 + items.length) % items.length;
    items[next]?.focus();
  }

  const scanDisabled = consent === "unavailable";

  return (
    <div className="pulse-dock-add-wrap" ref={wrapRef}>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          className="pulse-dock-menu"
          role="menu"
          aria-label="Add a bill"
          onKeyDown={handleMenuKeyDown}
        >
          <button
            type="button"
            role="menuitem"
            className="pulse-dock-menu-item"
            onClick={() => {
              const trigger = triggerRef.current;
              setOpen(false);
              if (trigger) onManual?.(trigger);
            }}
          >
            <span className="pulse-dock-menu-icon" aria-hidden="true">
              <PencilSimpleLineIcon size={20} weight="bold" />
            </span>
            <span className="pulse-dock-menu-text">
              <span className="pulse-dock-menu-title">Enter bill details</span>
              <span className="pulse-dock-menu-hint">Type the name, amount and due date</span>
            </span>
          </button>
          {scanDisabled ? (
            <span role="menuitem" className="pulse-dock-menu-item" aria-disabled="true">
              <span className="pulse-dock-menu-icon" aria-hidden="true">
                <ScanIcon size={20} weight="bold" />
              </span>
              <span className="pulse-dock-menu-text">
                <span className="pulse-dock-menu-title">Scan a receipt</span>
                <span className="pulse-dock-menu-hint">{scanReceiptHint(consent)}</span>
              </span>
            </span>
          ) : (
            <Link
              role="menuitem"
              className="pulse-dock-menu-item"
              href={scanReceiptHref(consent)}
              onClick={() => setOpen(false)}
            >
              <span className="pulse-dock-menu-icon" aria-hidden="true">
                <ScanIcon size={20} weight="bold" />
              </span>
              <span className="pulse-dock-menu-text">
                <span className="pulse-dock-menu-title">Scan a receipt</span>
                <span className="pulse-dock-menu-hint">{scanReceiptHint(consent)}</span>
              </span>
            </Link>
          )}
        </div>
      )}
      <button
        ref={triggerRef}
        type="button"
        className="pulse-dock-add"
        aria-label="Add bill"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-disabled={!enabled || undefined}
        data-open={open || undefined}
        onClick={() => {
          if (!enabled) return;
          setOpen((value) => !value);
        }}
      >
        <PlusIcon size={26} weight="bold" aria-hidden="true" />
      </button>
    </div>
  );
}
